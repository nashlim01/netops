// White-labelled SLA / uptime report generator.
//
// Produces a branded PDF per site via pdfkit. Numbers are simulated for the
// demo: uptime, monthly incident counts, and average time-to-resolution are
// mocked (real resolution-time tracking doesn't exist yet). Values are seeded
// by site name so a given site reports consistent figures across regenerations
// — makes the demo look credible rather than random.

import PDFDocument from "pdfkit";
import { branding } from "./branding.js";

// Mock MTTR baselines (minutes) by severity — what we'd compute from real
// resolution timestamps once tracking exists.
const MTTR_BASE = { critical: 24, warning: 51, info: 6 };

function seedFromString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 0xffffffff; // 0..1
}

function fmtPeriod(now = new Date()) {
  // Previous full calendar month as the reporting period.
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const opts = { year: "numeric", month: "long" };
  const fmt = (d) => d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  return {
    label: start.toLocaleDateString("en-US", opts),
    range: `${fmt(start)} – ${fmt(new Date(end.getTime() - 86400000))}`,
  };
}

// Build the (mostly mocked) report dataset for one site.
export function buildReportData(site, state, liveIncidents = []) {
  const devices = state.devices.filter((d) => d.site === site);
  const seed = seedFromString(site);

  // Uptime: simulate a strong-but-realistic figure, 99.20%–99.96%.
  const uptimePct = (99.2 + seed * 0.76).toFixed(2);

  // Monthly incident counts by severity — seeded so they're stable per site.
  const critical = Math.round(seed * 3); // 0–3
  const warning = Math.round(2 + seed * 6); // 2–8
  const info = Math.round(6 + seed * 14); // 6–20

  // Average time-to-resolution per severity (mocked, ± variance from seed).
  const mttr = Object.fromEntries(
    Object.entries(MTTR_BASE).map(([sev, base], i) => {
      const v = base * (0.8 + seedFromString(site + sev) * 0.5);
      return [sev, Math.round(v)];
    }),
  );

  // Overall weighted average MTTR across resolved incidents.
  const totalIncidents = critical + warning + info;
  const weightedMttr =
    totalIncidents === 0
      ? 0
      : Math.round(
          (critical * mttr.critical + warning * mttr.warning + info * mttr.info) /
            totalIncidents,
        );

  const period = fmtPeriod();

  return {
    site,
    generatedAt: new Date(),
    period,
    uptimePct,
    incidents: { critical, warning, info, total: totalIncidents },
    mttr,
    weightedMttr,
    liveActiveIncidents: liveIncidents.filter((i) => i.site === site).length,
    devices: devices.map((d) => ({ name: d.name, vendor: d.vendor, status: d.status })),
    deviceCount: devices.length,
    vendors: [...new Set(devices.map((d) => d.vendor))],
  };
}

const minsToHuman = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);

// Render the report to a PDF, streaming into the Express response.
export function renderReportPdf(res, data) {
  const c = branding.colors;
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  doc.pipe(res);

  const pageW = doc.page.width;
  const left = doc.page.margins.left;
  const right = pageW - doc.page.margins.right;
  const contentW = right - left;

  // ---- Header band with placeholder logo monogram ----
  doc.rect(0, 0, pageW, 92).fill(c.primary);
  // Logo tile
  doc.roundedRect(left, 26, 44, 44, 8).fill("#ffffff");
  doc.fillColor(c.primary).font("Helvetica-Bold").fontSize(16)
    .text(branding.logoText, left, 40, { width: 44, align: "center" });
  // Title block
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(18)
    .text(branding.companyName, left + 58, 30);
  doc.font("Helvetica").fontSize(11)
    .text(branding.reportTitle, left + 58, 54);
  doc.fontSize(9).fillColor("#dbe4ff")
    .text(`PLACEHOLDER BRANDING - swap per client`, left + 58, 72);

  doc.moveDown(2);
  let y = 116;

  // ---- Report meta ----
  doc.fillColor(c.text).font("Helvetica-Bold").fontSize(15).text(`Site: ${data.site}`, left, y);
  y += 22;
  doc.font("Helvetica").fontSize(10).fillColor(c.muted)
    .text(`Reporting period: ${data.period.label}  (${data.period.range})`, left, y);
  y += 14;
  doc.text(`Generated: ${data.generatedAt.toLocaleString("en-US")}`, left, y);
  y += 24;

  // ---- Big uptime number + KPIs row ----
  doc.save();
  doc.roundedRect(left, y, contentW, 70, 8).fill("#f3f6fc");
  doc.restore();
  const kpiW = contentW / 3;
  kpi(doc, left, y, kpiW, "UPTIME", `${data.uptimePct}%`, c.accent, c);
  kpi(doc, left + kpiW, y, kpiW, "INCIDENTS (GROUPED)", String(data.incidents.total), c.primary, c);
  kpi(doc, left + kpiW * 2, y, kpiW, "AVG TIME-TO-RESOLVE", minsToHuman(data.weightedMttr), c.warning, c);
  y += 90;

  // ---- Incidents by severity ----
  sectionTitle(doc, "Incidents by Severity", left, y, c);
  y += 24;
  const sevRows = [
    ["Critical", data.incidents.critical, data.mttr.critical, c.critical],
    ["Warning", data.incidents.warning, data.mttr.warning, c.warning],
    ["Info", data.incidents.info, data.mttr.info, c.info],
  ];
  // table header
  doc.font("Helvetica-Bold").fontSize(9).fillColor(c.muted);
  doc.text("SEVERITY", left, y);
  doc.text("COUNT", left + 220, y, { width: 80, align: "right" });
  doc.text("AVG TIME-TO-RESOLVE", left + 300, y, { width: contentW - 300, align: "right" });
  y += 14;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(c.rule).stroke();
  y += 8;
  for (const [label, count, mttr, color] of sevRows) {
    doc.circle(left + 5, y + 5, 4).fill(color);
    doc.fillColor(c.text).font("Helvetica").fontSize(11).text(label, left + 16, y);
    doc.text(String(count), left + 220, y, { width: 80, align: "right" });
    doc.fillColor(c.muted).text(minsToHuman(mttr), left + 300, y, { width: contentW - 300, align: "right" });
    y += 22;
  }
  doc.fontSize(8).fillColor(c.muted).font("Helvetica-Oblique")
    .text("Resolution times are simulated (placeholder - real resolution tracking not yet wired).", left, y);
  y += 26;

  // ---- Devices covered ----
  sectionTitle(doc, `SLA Coverage - ${data.deviceCount} devices (${data.vendors.join(", ")})`, left, y, c);
  y += 22;
  doc.font("Helvetica").fontSize(9).fillColor(c.text);
  const colW = contentW / 2;
  let col = 0;
  let rowY = y;
  for (const d of data.devices) {
    const x = left + col * colW;
    const dot = d.status === "online" ? c.accent : d.status === "offline" ? c.critical : c.warning;
    doc.circle(x + 4, rowY + 5, 3).fill(dot);
    doc.fillColor(c.text).text(`${d.name}  ·  ${d.vendor}  ·  ${d.status}`, x + 12, rowY, { width: colW - 16 });
    col = col === 0 ? 1 : 0;
    if (col === 0) rowY += 16;
    if (rowY > doc.page.height - 90) {
      doc.addPage();
      rowY = 60;
    }
  }
  y = rowY + 30;

  // ---- Scheduling note (concept supported; stubbed in this demo) ----
  doc.roundedRect(left, y, contentW, 40, 6).fillAndStroke("#fff8ec", c.warning);
  doc.fillColor(c.text).font("Helvetica-Bold").fontSize(9)
    .text("Automated delivery", left + 12, y + 9);
  doc.font("Helvetica").fontSize(9).fillColor(c.muted)
    .text("This report can be scheduled to generate and email monthly. (Scheduling is a stub in this demo.)", left + 12, y + 22, { width: contentW - 24 });

  // ---- Footer ----
  doc.fontSize(8).fillColor(c.muted).font("Helvetica")
    .text(branding.footer, left, doc.page.height - 60, { width: contentW, align: "center" });

  doc.end();
}

function kpi(doc, x, y, w, label, value, color, c) {
  doc.fillColor(c.muted).font("Helvetica-Bold").fontSize(8)
    .text(label, x + 14, y + 14, { width: w - 28 });
  doc.fillColor(color).font("Helvetica-Bold").fontSize(24)
    .text(value, x + 14, y + 28, { width: w - 28 });
}

function sectionTitle(doc, text, x, y, c) {
  doc.fillColor(c.primary).font("Helvetica-Bold").fontSize(12).text(text, x, y);
}
