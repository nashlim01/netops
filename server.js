// N-Base — multi-vendor network monitoring dashboard (demo prototype).
// Single deployable Express app. In-memory state only (no DB).

import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createFleet,
  evolveFleet,
  scenarioSiteOutage,
  scenarioFlappingDevice,
  scenarioUplinkFailure,
  infraAlert,
  VENDORS,
} from "./src/mockData.js";
import { groupIncidents, incidentSignature } from "./src/grouping.js";
import { summarizeIncident, llmEnabled } from "./src/llm.js";
import { buildReportData, renderReportPdf } from "./src/slaReport.js";
import { Notifier, THRESHOLDS } from "./src/notifications.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 7000);
const MAX_ALERT_LOG = 500;

// ---- In-memory state ----
const state = createFleet();
const alertLog = []; // raw alerts, newest pushed last
let pendingForced = []; // canned-scenario overrides applied on next tick
const summaryCache = new Map(); // incidentSignature -> { summary, suggestedAction, source }
const notifier = new Notifier(); // simulated WhatsApp critical alerts

function recordAlerts(alerts) {
  for (const a of alerts) alertLog.push(a);
  if (alertLog.length > MAX_ALERT_LOG) alertLog.splice(0, alertLog.length - MAX_ALERT_LOG);
}

// Current grouped incidents, each tagged with its stable signature.
function currentIncidents() {
  return groupIncidents(alertLog, state.devices, new Date(), state.infra).map((inc) => ({
    ...inc,
    signature: incidentSignature(inc),
  }));
}

const baseUrl = () => `http://localhost:${PORT}`;

// Simulated polling loop — makes the dashboard feel live.
function tick({ onlyForced = false } = {}) {
  const forced = pendingForced;
  pendingForced = [];
  // Sites with a dead uplink are frozen: their APs can't recover on their own.
  const lockedSites = state.infra.filter((i) => i.status !== "online").map((i) => i.site);
  const alerts = evolveFleet(state, { forced, onlyForced, lockedSites });
  recordAlerts(alerts);
  // After each poll, fire simulated WhatsApp alerts for any new incidents
  // that meet the configured severity threshold.
  notifier.process(currentIncidents(), baseUrl());
}
setInterval(tick, POLL_INTERVAL_MS);
tick(); // seed one cycle immediately

// ---- Helpers ----
function fleetSummary() {
  const byStatus = { online: 0, offline: 0, flapping: 0, degraded: 0 };
  const byVendor = {};
  const bySite = {};
  for (const d of state.devices) {
    byStatus[d.status] = (byStatus[d.status] || 0) + 1;
    byVendor[d.vendor] ??= { online: 0, offline: 0, flapping: 0, degraded: 0, total: 0 };
    byVendor[d.vendor][d.status]++;
    byVendor[d.vendor].total++;
    bySite[d.site] ??= { online: 0, offline: 0, flapping: 0, degraded: 0, total: 0 };
    bySite[d.site][d.status]++;
    bySite[d.site].total++;
  }
  return { total: state.devices.length, byStatus, byVendor, bySite };
}

// ---- API ----

// Fleet health overview + full device list.
app.get("/api/fleet", (req, res) => {
  res.json({
    generatedAt: new Date().toISOString(),
    pollIntervalMs: POLL_INTERVAL_MS,
    vendors: VENDORS,
    sites: state.sites,
    summary: fleetSummary(),
    devices: state.devices,
    infra: state.infra,
  });
});

// Raw alert log (the "before grouping" view).
app.get("/api/alerts", (req, res) => {
  res.json({ count: alertLog.length, alerts: [...alertLog].reverse() });
});

// Grouped incidents, each enriched with a cached LLM summary if available.
app.get("/api/incidents", (req, res) => {
  const enriched = currentIncidents().map((inc) => ({
    ...inc,
    ai: summaryCache.get(inc.signature) || null,
  }));
  res.json({
    generatedAt: new Date().toISOString(),
    llmEnabled: llmEnabled(),
    rawAlertCount: alertLog.length,
    incidentCount: enriched.length,
    incidents: enriched,
  });
});

// Generate (or return cached) AI summary for one incident.
app.post("/api/incidents/:signature/summarize", async (req, res) => {
  const incident = currentIncidents().find(
    (inc) => inc.signature === req.params.signature,
  );
  if (!incident) {
    return res.status(404).json({ error: "Incident no longer active" });
  }
  const sig = incident.signature;
  if (summaryCache.has(sig)) {
    return res.json({ signature: sig, ai: summaryCache.get(sig), cached: true });
  }
  const ai = await summarizeIncident(incident);
  summaryCache.set(sig, ai);
  res.json({ signature: sig, ai, cached: false });
});

// ---- Feature 1: White-labelled SLA / uptime report (branded PDF) ----

// Preview the report data as JSON (used by the UI before download, optional).
app.get("/api/report/:site/data", (req, res) => {
  const site = req.params.site;
  if (!state.sites.includes(site)) return res.status(404).json({ error: "Unknown site" });
  res.json(buildReportData(site, state, currentIncidents()));
});

// Download the branded PDF report for a site.
app.get("/api/report/:site", (req, res) => {
  const site = req.params.site;
  if (!state.sites.includes(site)) return res.status(404).send("Unknown site");
  const data = buildReportData(site, state, currentIncidents());
  const filename = `SLA-Report-${site.replace(/[^a-z0-9]+/gi, "-")}-${data.period.label.replace(/\s+/g, "-")}.pdf`;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  renderReportPdf(res, data);
});

// Stub: monthly scheduling. Concept is "supported" in the UI; not wired to a
// real scheduler for this demo.
app.post("/api/report/:site/schedule", (req, res) => {
  const site = req.params.site;
  if (!state.sites.includes(site)) return res.status(404).json({ error: "Unknown site" });
  // TODO(real): register a monthly cron job to generate + email this report.
  res.json({
    scheduled: true,
    stub: true,
    site,
    cadence: "monthly",
    note: "Scheduling is a stub in this demo — no real cron job was created.",
  });
});

// ---- Feature 2: Simulated WhatsApp critical-incident alerts ----

// Recent simulated WhatsApp messages + current settings.
app.get("/api/notifications", (req, res) => {
  res.json({
    threshold: notifier.threshold,
    thresholds: Object.keys(THRESHOLDS),
    count: notifier.log.length,
    messages: notifier.recent(20),
  });
});

// Configure the alert severity threshold (Critical only / Critical+Warning / All).
app.post("/api/settings/threshold", (req, res) => {
  const { threshold } = req.body || {};
  if (!THRESHOLDS[threshold]) {
    return res.status(400).json({ error: `Unknown threshold. Use one of: ${Object.keys(THRESHOLDS).join(", ")}` });
  }
  notifier.setThreshold(threshold);
  // Re-evaluate current incidents so newly-in-scope ones alert immediately.
  notifier.process(currentIncidents(), baseUrl());
  res.json({ threshold: notifier.threshold });
});

// ---- Canned demo scenarios (deterministic "wow moments") ----

app.post("/api/simulate/site-outage", (req, res) => {
  const { site } = req.body || {};
  const scenario = scenarioSiteOutage(state, site);
  pendingForced = scenario.forced;
  tick({ onlyForced: true }); // apply just the outage, immediately, no extra drift
  res.json({
    triggered: "site-outage",
    site: scenario.site,
    affectedCount: scenario.forced.length,
  });
});

app.post("/api/simulate/flapping", (req, res) => {
  const { deviceId } = req.body || {};
  const scenario = scenarioFlappingDevice(state, deviceId);
  // Push several flap events for just this device (onlyForced) so the rest of
  // the fleet isn't perturbed — keeps the result a clean single-device incident.
  pendingForced = scenario.forced;
  tick({ onlyForced: true });
  // A few more rapid flaps to build the "deduped" count.
  for (let i = 0; i < 3; i++) {
    pendingForced = [{ deviceId: scenario.deviceId, status: i % 2 ? "flapping" : "online" }];
    tick({ onlyForced: true });
    pendingForced = [{ deviceId: scenario.deviceId, status: "flapping" }];
    tick({ onlyForced: true });
  }
  res.json({ triggered: "flapping", site: scenario.site, deviceId: scenario.deviceId });
});

// Root-cause demo: kill (or restore) a site's uplink switch. Toggle semantics —
// if any uplink is currently down, this restores it; otherwise it fails one.
app.post("/api/simulate/uplink-failure", (req, res) => {
  const downSwitch = state.infra.find((i) => i.status !== "online");

  if (downSwitch) {
    // Restore: switch back online + all its APs recover (generates recovery alerts).
    recordAlerts([infraAlert(downSwitch, "online")]);
    pendingForced = state.devices
      .filter((d) => d.site === downSwitch.site)
      .map((d) => ({ deviceId: d.id, status: "online" }));
    tick({ onlyForced: true });
    return res.json({
      triggered: "uplink-restore",
      site: downSwitch.site,
      switch: downSwitch.name,
    });
  }

  const { site } = req.body || {};
  const scenario = scenarioUplinkFailure(state, site);
  const sw = state.infra.find((i) => i.id === scenario.switchId);
  recordAlerts([infraAlert(sw, "offline")]);
  pendingForced = scenario.forced;
  tick({ onlyForced: true });
  res.json({
    triggered: "uplink-failure",
    site: scenario.site,
    switch: sw.name,
    affectedCount: scenario.forced.length,
  });
});

app.listen(PORT, () => {
  console.log(`\n  N-Base dashboard running → http://localhost:${PORT}`);
  console.log(`  LLM summaries: ${llmEnabled() ? "ENABLED (Anthropic API)" : "FALLBACK mode (no ANTHROPIC_API_KEY)"}`);
  console.log(`  SLA PDF reports: ON   ·   WhatsApp alerts: SIMULATED (threshold: ${notifier.threshold})`);
  console.log(`  Simulated polling every ${POLL_INTERVAL_MS}ms\n`);
});
