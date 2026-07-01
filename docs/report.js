// SLA report for the static build.
//
// `buildReportData` is the same (mocked, seeded-per-site) dataset builder as the
// Node app (src/slaReport.js). The PDF is rendered client-side with jsPDF
// (loaded from CDN, exposed as window.jspdf) instead of server-side pdfkit —
// same layout, browser-native download.

import { branding } from "./branding.js";

const MTTR_BASE = { critical: 24, warning: 51, info: 6 };

function seedFromString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 0xffffffff;
}

function fmtPeriod(now = new Date()) {
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const opts = { year: "numeric", month: "long" };
  const fmt = (d) => d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  return {
    label: start.toLocaleDateString("en-US", opts),
    range: `${fmt(start)} - ${fmt(new Date(end.getTime() - 86400000))}`,
  };
}

export function buildReportData(site, state, liveIncidents = []) {
  const devices = state.devices.filter((d) => d.site === site);
  const seed = seedFromString(site);
  const uptimePct = (99.2 + seed * 0.76).toFixed(2);
  const critical = Math.round(seed * 3);
  const warning = Math.round(2 + seed * 6);
  const info = Math.round(6 + seed * 14);
  const mttr = Object.fromEntries(
    Object.entries(MTTR_BASE).map(([sev, base]) => {
      const v = base * (0.8 + seedFromString(site + sev) * 0.5);
      return [sev, Math.round(v)];
    }),
  );
  const totalIncidents = critical + warning + info;
  const weightedMttr =
    totalIncidents === 0
      ? 0
      : Math.round(
          (critical * mttr.critical + warning * mttr.warning + info * mttr.info) / totalIncidents,
        );
  return {
    site,
    generatedAt: new Date(),
    period: fmtPeriod(),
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

// Render + trigger download of the branded PDF via jsPDF. Coordinates are in
// points on A4, with baseline:"top" so y is the top of the text (matching how
// the pdfkit version was laid out).
export function downloadReportPdf(data) {
  const { jsPDF } = window.jspdf;
  const c = branding.colors;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const left = 50;
  const right = pageW - 50;
  const contentW = right - left;

  const fill = (hex) => doc.setFillColor(hex);
  const stroke = (hex) => doc.setDrawColor(hex);
  const ink = (hex) => doc.setTextColor(hex);
  const font = (style, size) => { doc.setFont("helvetica", style); doc.setFontSize(size); };
  const text = (str, x, y, opts = {}) => doc.text(String(str), x, y, { baseline: "top", ...opts });

  // Header band + logo tile
  fill(c.primary); doc.rect(0, 0, pageW, 92, "F");
  fill("#ffffff"); doc.roundedRect(left, 26, 44, 44, 8, 8, "F");
  ink(c.primary); font("bold", 16); text(branding.logoText, left + 22, 40, { align: "center" });
  ink("#ffffff"); font("bold", 18); text(branding.companyName, left + 58, 30);
  font("normal", 11); text(branding.reportTitle, left + 58, 54);
  ink("#dbe4ff"); font("normal", 9); text("PLACEHOLDER BRANDING - swap per client", left + 58, 72);

  let y = 116;
  ink(c.text); font("bold", 15); text(`Site: ${data.site}`, left, y); y += 22;
  ink(c.muted); font("normal", 10);
  text(`Reporting period: ${data.period.label}  (${data.period.range})`, left, y); y += 14;
  text(`Generated: ${data.generatedAt.toLocaleString("en-US")}`, left, y); y += 24;

  // KPI row
  fill("#f3f6fc"); doc.roundedRect(left, y, contentW, 70, 8, 8, "F");
  const kpiW = contentW / 3;
  kpi(doc, left, y, "UPTIME", `${data.uptimePct}%`, c.accent, c);
  kpi(doc, left + kpiW, y, "INCIDENTS (GROUPED)", String(data.incidents.total), c.primary, c);
  kpi(doc, left + kpiW * 2, y, "AVG TIME-TO-RESOLVE", minsToHuman(data.weightedMttr), c.warning, c);
  y += 90;

  // Incidents by severity
  ink(c.primary); font("bold", 12); text("Incidents by Severity", left, y); y += 24;
  ink(c.muted); font("bold", 9);
  text("SEVERITY", left, y);
  text("COUNT", left + 300, y, { align: "right" });
  text("AVG TIME-TO-RESOLVE", right, y, { align: "right" });
  y += 14;
  stroke(c.rule); doc.line(left, y, right, y); y += 8;
  const sevRows = [
    ["Critical", data.incidents.critical, data.mttr.critical, c.critical],
    ["Warning", data.incidents.warning, data.mttr.warning, c.warning],
    ["Info", data.incidents.info, data.mttr.info, c.info],
  ];
  for (const [label, count, mttr, color] of sevRows) {
    fill(color); doc.circle(left + 5, y + 6, 4, "F");
    ink(c.text); font("normal", 11);
    text(label, left + 16, y);
    text(String(count), left + 300, y, { align: "right" });
    ink(c.muted); text(minsToHuman(mttr), right, y, { align: "right" });
    y += 22;
  }
  ink(c.muted); font("italic", 8);
  text("Resolution times are simulated (placeholder - real resolution tracking not yet wired).", left, y);
  y += 26;

  // SLA coverage
  ink(c.primary); font("bold", 12);
  text(`SLA Coverage - ${data.deviceCount} devices (${data.vendors.join(", ")})`, left, y); y += 22;
  font("normal", 9);
  const colW = contentW / 2;
  let col = 0, rowY = y;
  for (const d of data.devices) {
    const x = left + col * colW;
    const dot = d.status === "online" ? c.accent : d.status === "offline" ? c.critical : c.warning;
    fill(dot); doc.circle(x + 4, rowY + 5, 3, "F");
    ink(c.text); text(`${d.name}  -  ${d.vendor}  -  ${d.status}`, x + 12, rowY, { maxWidth: colW - 16 });
    col = col === 0 ? 1 : 0;
    if (col === 0) rowY += 16;
    if (rowY > pageH - 90) { doc.addPage(); rowY = 60; }
  }
  y = rowY + 30;

  // Scheduling note
  fill("#fff8ec"); stroke(c.warning); doc.roundedRect(left, y, contentW, 40, 6, 6, "FD");
  ink(c.text); font("bold", 9); text("Automated delivery", left + 12, y + 9);
  ink(c.muted); font("normal", 9);
  text("This report can be scheduled to generate and email monthly. (Scheduling is a stub in this demo.)",
    left + 12, y + 22, { maxWidth: contentW - 24 });

  // Footer
  ink(c.muted); font("normal", 8);
  text(branding.footer, left, pageH - 50, { maxWidth: contentW, align: "center" }, );

  const filename = `SLA-Report-${data.site.replace(/[^a-z0-9]+/gi, "-")}-${data.period.label.replace(/\s+/g, "-")}.pdf`;
  doc.save(filename);
}

function kpi(doc, x, y, label, value, color, c) {
  doc.setTextColor(c.muted); doc.setFont("helvetica", "bold"); doc.setFontSize(8);
  doc.text(label, x + 14, y + 14, { baseline: "top", maxWidth: 150 });
  doc.setTextColor(color); doc.setFontSize(24);
  doc.text(String(value), x + 14, y + 30, { baseline: "top" });
}
