// Client-side engine for the static (GitHub Pages) build.
//
// This is the browser port of server.js: it holds the in-memory fleet state,
// runs the simulated polling loop, and exposes the same data shapes the
// frontend consumed from the REST API — so app.js barely changes (its
// getJSON/postJSON just call these methods instead of fetch).

import {
  createFleet,
  evolveFleet,
  scenarioSiteOutage,
  scenarioFlappingDevice,
  scenarioUplinkFailure,
  infraAlert,
  VENDORS,
} from "./mockData.js";
import { groupIncidents, incidentSignature } from "./grouping.js";
import { Notifier, THRESHOLDS } from "./notifications.js";
import { fallbackSummary } from "./summary.js";
import { buildReportData, downloadReportPdf } from "./report.js";

const POLL_INTERVAL_MS = 7000;
const MAX_ALERT_LOG = 500;

const state = createFleet();
const alertLog = [];
let pendingForced = [];
const summaryCache = new Map();
const notifier = new Notifier();

function recordAlerts(alerts) {
  for (const a of alerts) alertLog.push(a);
  if (alertLog.length > MAX_ALERT_LOG) alertLog.splice(0, alertLog.length - MAX_ALERT_LOG);
}

function currentIncidents() {
  return groupIncidents(alertLog, state.devices, new Date(), state.infra).map((inc) => ({
    ...inc,
    signature: incidentSignature(inc),
  }));
}

function tick({ onlyForced = false } = {}) {
  const forced = pendingForced;
  pendingForced = [];
  // Sites with a dead uplink are frozen: their APs can't recover on their own.
  const lockedSites = state.infra.filter((i) => i.status !== "online").map((i) => i.site);
  recordAlerts(evolveFleet(state, { forced, onlyForced, lockedSites }));
  notifier.process(currentIncidents(), "");
}
setInterval(() => tick(), POLL_INTERVAL_MS);
tick();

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

// Public API — mirrors the REST endpoints the server exposed.
export const Engine = {
  fleet() {
    return {
      generatedAt: new Date().toISOString(),
      pollIntervalMs: POLL_INTERVAL_MS,
      vendors: VENDORS,
      sites: state.sites,
      summary: fleetSummary(),
      devices: state.devices,
      infra: state.infra,
    };
  },

  alerts() {
    return { count: alertLog.length, alerts: [...alertLog].reverse() };
  },

  incidents() {
    const enriched = currentIncidents().map((inc) => ({
      ...inc,
      ai: summaryCache.get(inc.signature) || null,
    }));
    return {
      generatedAt: new Date().toISOString(),
      llmEnabled: false, // static build → rule-based summaries only
      rawAlertCount: alertLog.length,
      incidentCount: enriched.length,
      incidents: enriched,
    };
  },

  summarize(signature) {
    const inc = currentIncidents().find((i) => i.signature === signature);
    if (!inc) return { error: "Incident no longer active" };
    if (!summaryCache.has(signature)) {
      summaryCache.set(signature, { ...fallbackSummary(inc), source: "fallback" });
    }
    return { signature, ai: summaryCache.get(signature) };
  },

  simulateSiteOutage(body = {}) {
    const scenario = scenarioSiteOutage(state, body.site);
    pendingForced = scenario.forced;
    tick({ onlyForced: true });
    return { triggered: "site-outage", site: scenario.site, affectedCount: scenario.forced.length };
  },

  simulateFlapping(body = {}) {
    const scenario = scenarioFlappingDevice(state, body.deviceId);
    pendingForced = scenario.forced;
    tick({ onlyForced: true });
    for (let i = 0; i < 3; i++) {
      pendingForced = [{ deviceId: scenario.deviceId, status: i % 2 ? "flapping" : "online" }];
      tick({ onlyForced: true });
      pendingForced = [{ deviceId: scenario.deviceId, status: "flapping" }];
      tick({ onlyForced: true });
    }
    return { triggered: "flapping", site: scenario.site, deviceId: scenario.deviceId };
  },

  // Toggle: fail a site's uplink switch, or restore the one that's down.
  simulateUplink(body = {}) {
    const downSwitch = state.infra.find((i) => i.status !== "online");
    if (downSwitch) {
      recordAlerts([infraAlert(downSwitch, "online")]);
      pendingForced = state.devices
        .filter((d) => d.site === downSwitch.site)
        .map((d) => ({ deviceId: d.id, status: "online" }));
      tick({ onlyForced: true });
      return { triggered: "uplink-restore", site: downSwitch.site, switch: downSwitch.name };
    }
    const scenario = scenarioUplinkFailure(state, body.site);
    const sw = state.infra.find((i) => i.id === scenario.switchId);
    recordAlerts([infraAlert(sw, "offline")]);
    pendingForced = scenario.forced;
    tick({ onlyForced: true });
    return {
      triggered: "uplink-failure",
      site: scenario.site,
      switch: sw.name,
      affectedCount: scenario.forced.length,
    };
  },

  notifications() {
    return {
      threshold: notifier.threshold,
      thresholds: Object.keys(THRESHOLDS),
      count: notifier.log.length,
      messages: notifier.recent(20),
    };
  },

  setThreshold(threshold) {
    if (!THRESHOLDS[threshold]) return { error: "unknown threshold" };
    notifier.setThreshold(threshold);
    notifier.process(currentIncidents(), "");
    return { threshold: notifier.threshold };
  },

  reportData(site) {
    if (!state.sites.includes(site)) return { error: "Unknown site" };
    return buildReportData(site, state, currentIncidents());
  },

  schedule(site) {
    return { scheduled: true, stub: true, site, cadence: "monthly",
      note: "Scheduling is a stub in this demo." };
  },

  downloadReport(site) {
    if (!state.sites.includes(site)) return;
    downloadReportPdf(buildReportData(site, state, currentIncidents()));
  },
};
