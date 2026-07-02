// N-Base frontend — renders the live dashboard.
//
// STATIC BUILD: instead of fetching a REST API, getJSON/postJSON dispatch to
// the in-browser Engine (docs/engine.js), which holds state and runs the
// simulated polling loop client-side. Same data shapes, no server needed.

import { Engine } from "./engine.js";

const $ = (sel) => document.querySelector(sel);
const STATUS_ORDER = ["online", "degraded", "flapping", "offline"];

let rawVisible = false;
let selectedSite = null;
const summarizing = new Set(); // incident signatures currently being summarized

// Route the old REST calls to the local Engine. Kept async so callers are
// unchanged. A thrown error mirrors a 404 from the server.
async function getJSON(url) {
  if (url === "/api/fleet") return Engine.fleet();
  if (url === "/api/incidents") return Engine.incidents();
  if (url === "/api/alerts") return Engine.alerts();
  if (url === "/api/notifications") return Engine.notifications();
  const rd = url.match(/^\/api\/report\/([^/]+)\/data$/);
  if (rd) return orThrow(Engine.reportData(decodeURIComponent(rd[1])));
  throw new Error(`unknown GET ${url}`);
}
async function postJSON(url, body = {}) {
  if (url === "/api/simulate/site-outage") return Engine.simulateSiteOutage(body);
  if (url === "/api/simulate/flapping") return Engine.simulateFlapping(body);
  if (url === "/api/simulate/uplink-failure") return Engine.simulateUplink(body);
  if (url === "/api/settings/threshold") return Engine.setThreshold(body.threshold);
  const sum = url.match(/^\/api\/incidents\/(.+)\/summarize$/);
  if (sum) return Engine.summarize(decodeURIComponent(sum[1]));
  const sch = url.match(/^\/api\/report\/([^/]+)\/schedule$/);
  if (sch) return Engine.schedule(decodeURIComponent(sch[1]));
  throw new Error(`unknown POST ${url}`);
}
function orThrow(r) {
  if (r && r.error) throw new Error(r.error);
  return r;
}

// ---------- Renderers ----------

function renderFleet(data) {
  const s = data.summary;
  $("#fleetMeta").textContent =
    `${s.total} APs · ${data.vendors.join(" / ")} · ${data.sites.length} sites`;
  $("#pollHint").textContent = `· ${Math.round(data.pollIntervalMs / 1000)}s`;

  $("#statCards").innerHTML = STATUS_ORDER.map(
    (st) => `
    <div class="stat ${st}">
      <div class="num">${s.byStatus[st] || 0}</div>
      <div class="label">${st}</div>
    </div>`,
  ).join("") +
    `<div class="stat"><div class="num">${s.total}</div><div class="label">total</div></div>`;

  renderHealthDonut(s);
  renderMatrix(data);
  renderDeviceWall(data);

  // Uplink demo button doubles as the restore control while a switch is down.
  const downSw = (data.infra || []).find((i) => i.status !== "online");
  const upBtn = $("#btnUplink");
  upBtn.classList.toggle("restore", !!downSw);
  upBtn.textContent = downSw
    ? `🔧 Restore uplink (${downSw.name})`
    : "🔌 Simulate uplink failure";

  // Site drill-down selector
  const sel = $("#siteSelect");
  if (sel.options.length !== data.sites.length) {
    sel.innerHTML = data.sites.map((s) => `<option value="${s}">${s}</option>`).join("");
    selectedSite = selectedSite || data.sites[0];
    sel.value = selectedSite;
  }
  // SLA report site selector (independent of drill-down)
  const rsel = $("#reportSiteSelect");
  if (rsel.options.length !== data.sites.length) {
    rsel.innerHTML = data.sites.map((s) => `<option value="${s}">${s}</option>`).join("");
  }
  renderSiteDevices(data.devices);
}

const STATUS_COLOR = {
  online: "var(--online)",
  degraded: "var(--degraded)",
  flapping: "var(--flapping)",
  offline: "var(--offline)",
};

// Overall fleet-health donut (SVG) with healthy % in the center.
function renderHealthDonut(s) {
  const total = s.total || 1;
  const R = 70, C = 2 * Math.PI * R;
  let offset = 0;
  const segs = STATUS_ORDER.map((st) => {
    const n = s.byStatus[st] || 0;
    const frac = n / total;
    const len = frac * C;
    const seg = `<circle r="${R}" cx="80" cy="80" fill="none"
      stroke="${STATUS_COLOR[st]}" stroke-width="20"
      stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}"></circle>`;
    offset += len;
    return n ? seg : "";
  }).join("");

  const healthyPct = Math.round(((s.byStatus.online || 0) / total) * 100);
  $("#healthDonut").innerHTML = `
    <svg viewBox="0 0 160 160" width="160" height="160">
      <circle r="70" cx="80" cy="80" fill="none" stroke="#0e1320" stroke-width="20"></circle>
      ${segs}
    </svg>
    <div class="donut-center">
      <div>
        <div class="dc-num" style="color:${healthyPct >= 95 ? "var(--online)" : healthyPct >= 85 ? "var(--flapping)" : "var(--offline)"}">${healthyPct}%</div>
        <div class="dc-lbl">healthy</div>
      </div>
    </div>`;

  $("#donutLegend").innerHTML = STATUS_ORDER.map(
    (st) => `<span><i class="${st}"></i>${st} <b>${s.byStatus[st] || 0}</b></span>`,
  ).join("");
}

// Site × Vendor matrix — one cell per (site, vendor), colored by health ratio.
function renderMatrix(data) {
  const vendors = data.vendors;
  const sites = data.sites;

  // Build site → vendor → {status counts, total} from the device list.
  const m = {};
  for (const d of data.devices) {
    m[d.site] ??= {};
    m[d.site][d.vendor] ??= { online: 0, degraded: 0, flapping: 0, offline: 0, total: 0 };
    m[d.site][d.vendor][d.status]++;
    m[d.site][d.vendor].total++;
  }

  const cols = `180px repeat(${vendors.length}, 1fr)`;
  const header =
    `<div class="mrow" style="grid-template-columns:${cols}">` +
    `<div class="mhead">site \\ vendor</div>` +
    vendors.map((v) => `<div class="mhead col">${v}</div>`).join("") +
    `</div>`;

  const rows = sites
    .map((site) => {
      const cells = vendors
        .map((v) => {
          const c = m[site]?.[v];
          if (!c || !c.total) return `<div class="mcell empty">—</div>`;
          const bad = c.degraded + c.flapping + c.offline;
          const health = (c.total - bad) / c.total;
          // Green→amber→red wash by health; red dominates if any offline.
          const bg = c.offline
            ? `rgba(239,77,77,${0.25 + 0.5 * (c.offline / c.total)})`
            : health === 1
              ? "rgba(47,191,113,0.22)"
              : `rgba(245,166,35,${0.18 + 0.4 * (bad / c.total)})`;
          const badTxt = bad ? `${bad} affected` : "all up";
          return `
          <div class="mcell" style="background:${bg}"
               data-tip="${site} · ${v}: ${c.online} online / ${c.total}">
            <div class="mc-frac">${c.total - bad}/${c.total}</div>
            <div class="mc-bad" style="color:${bad ? (c.offline ? "var(--offline)" : "var(--flapping)") : "var(--muted)"}">${badTxt}</div>
          </div>`;
        })
        .join("");
      return `<div class="mrow" style="grid-template-columns:${cols}"><div class="mlabel" title="${site}">${site}</div>${cells}</div>`;
    })
    .join("");

  $("#healthMatrix").innerHTML = header + rows;
}

// Device wall — every AP as a tile, grouped by site. Outages cluster visibly.
function renderDeviceWall(data) {
  const bySite = {};
  for (const d of data.devices) (bySite[d.site] ??= []).push(d);

  $("#deviceWall").innerHTML = data.sites
    .map((site) => {
      const list = (bySite[site] || []).slice().sort((a, b) => a.name.localeCompare(b.name));
      const bad = list.filter((d) => d.status !== "online").length;
      const sw = (data.infra || []).find((i) => i.site === site);
      const swChip = sw
        ? `<span class="sw-chip ${sw.status === "online" ? "online" : "offline"}"
             title="uplink switch">⬡ ${sw.name}${sw.status !== "online" ? " · UPLINK DOWN" : ""}</span>`
        : "";
      const tiles = list
        .map(
          (d) =>
            `<div class="tile ${d.status} v-${d.vendor}" data-tip="${d.name} · ${d.vendor} · ${d.status} · ${d.clients} clients"></div>`,
        )
        .join("");
      return `
      <div class="wall-site">
        <div class="wall-site-head">
          <span class="wall-site-name">${site} ${swChip}</span>
          <span class="wall-site-meta">${list.length - bad}/${list.length} up${bad ? ` · <b style="color:var(--offline)">${bad} affected</b>` : ""}</span>
        </div>
        <div class="wall-tiles">${tiles}</div>
      </div>`;
    })
    .join("");
}

function renderSiteDevices(devices) {
  const site = $("#siteSelect").value || selectedSite;
  const list = devices.filter((d) => d.site === site);
  $("#siteDevices").innerHTML = list
    .map(
      (d) => `
    <div class="device">
      <div class="device-name">
        <span class="vdot vendor-${d.vendor}" style="width:8px;height:8px;border-radius:50%;display:inline-block"></span>
        ${d.name}
      </div>
      <div class="device-vendor">${d.vendor} · ${d.site}</div>
      <div class="device-stats">
        <span class="status-tag status-${d.status}">${d.status}</span><br/>
        ${d.clients} clients · ${d.channelUtil}% ch-util<br/>
        uptime ${fmtUptime(d.uptimeSec)} · seen ${fmtAgo(d.lastCheckIn)}
      </div>
    </div>`,
    )
    .join("");
}

function renderIncidents(data) {
  $("#incCount").textContent = data.incidentCount;
  $("#llmBadge").className = `badge ${data.llmEnabled ? "badge-on" : "badge-off"}`;
  $("#llmBadge").textContent = data.llmEnabled ? "AI: live" : "AI: fallback";

  // Surface active-incident count on the Operations tab so it's visible from
  // the Fleet Health tab during a pitch.
  const opsBadge = $("#opsBadge");
  const hasCritical = data.incidents.some((i) => i.severity === "critical");
  opsBadge.textContent = data.incidentCount;
  opsBadge.classList.toggle("hidden", data.incidentCount === 0);
  opsBadge.style.background = hasCritical ? "var(--offline)" : "var(--flapping)";
  opsBadge.style.color = hasCritical ? "#fff" : "#1a1206";

  const box = $("#incidents");
  if (!data.incidents.length) {
    box.innerHTML = `<div class="empty">No active incidents. Fleet is healthy — or trigger a demo scenario above.</div>`;
    return;
  }

  box.innerHTML = data.incidents
    .map((inc) => {
      const devices = inc.devices
        .map(
          (d) =>
            `<span class="chip"><span class="vdot vendor-${d.vendor}"></span>${d.name} · ${d.status}</span>`,
        )
        .join("");

      const ai = inc.ai
        ? `
        <div class="ai-box">
          <div class="ai-head">✦ AI summary</div>
          <div class="ai-summary">${escapeHtml(inc.ai.summary)}</div>
          <div class="ai-action"><b>Next step:</b> ${escapeHtml(inc.ai.suggestedAction)}</div>
          <div class="ai-source">source: ${inc.ai.source}</div>
        </div>`
        : `<button class="btn-ai" data-sig="${inc.signature}" ${summarizing.has(inc.signature) ? "disabled" : ""}>
             ${summarizing.has(inc.signature) ? "Generating…" : "✦ Generate AI summary"}
           </button>`;

      const rootCause = inc.rootCause
        ? `
        <div class="rootcause">
          <span class="rc-badge">ROOT CAUSE</span>
          <span><b>${escapeHtml(inc.rootCause.name)}</b> (uplink switch) down —
            ${inc.deviceCount} AP alarms correlated as symptoms</span>
        </div>
        <div class="symptoms-label">Symptom devices (suppressed from alerting):</div>`
        : "";

      return `
      <div class="incident ${inc.severity}" id="${inc.signature}">
        <div class="incident-top">
          <div class="incident-title">${escapeHtml(inc.title)}</div>
          <span class="sev ${inc.severity}">${inc.severity}</span>
        </div>
        <div class="incident-meta">
          ${inc.rootCause ? "Root-cause incident" : inc.kind === "site" ? "Site incident" : "Device incident"} ·
          ${inc.alertCount} raw alert(s) grouped · ${inc.vendors.join(", ")} ·
          first ${fmtAgo(inc.firstSeen)}
        </div>
        ${rootCause}
        <div class="incident-devices">${devices}</div>
        ${ai}
      </div>`;
    })
    .join("");

  box.querySelectorAll(".btn-ai").forEach((btn) =>
    btn.addEventListener("click", () => summarize(btn.dataset.sig)),
  );

  // Auto-summarize the top (most severe) incident so a live pitch always
  // shows the AI feature without a manual click.
  const top = data.incidents[0];
  if (top && !top.ai && !summarizing.has(top.signature)) {
    summarize(top.signature);
  }
}

function renderRaw(data) {
  $("#rawCount").textContent = data.count;
  if (!rawVisible) return;
  $("#rawLog").innerHTML = data.alerts
    .slice(0, 120)
    .map(
      (a) => `
    <div class="raw-row">
      <span class="ts">${fmtTime(a.ts)}</span>
      <span class="raw-sev ${a.severity}">${a.severity}</span>
      <span>${escapeHtml(a.message)}</span>
    </div>`,
    )
    .join("");
}

function renderNotifications(data) {
  const sel = $("#thresholdSelect");
  if (document.activeElement !== sel) sel.value = data.threshold;

  const box = $("#waBubbles");
  if (!data.messages.length) {
    box.innerHTML = `<div class="wa-empty">No alerts yet. Trigger a Critical incident (e.g. the site-outage demo) to see a simulated WhatsApp message.</div>`;
    return;
  }
  box.innerHTML = data.messages
    .map((m) => {
      // Render the message body with the link as a real anchor.
      const lines = m.body.split("\n");
      const html = lines
        .map((line) => {
          if (line.startsWith("View:")) {
            return `View: <a class="wa-link" href="#${m.signature}">open incident</a>`;
          }
          return escapeHtml(line).replace(/\*(.+?)\*/g, "<b>$1</b>");
        })
        .join("<br/>");
      return `
      <div class="wa-bubble ${m.severity}">
        <div class="wa-body">${html}</div>
        <div class="wa-meta"><span>to ${escapeHtml(m.to)}</span><span>${fmtTime(m.sentAt)} ✓✓</span></div>
      </div>`;
    })
    .join("");
}

function renderReportPreview(data) {
  $("#reportPreview").innerHTML = `
    <div class="rp"><div class="num" style="color:var(--online)">${data.uptimePct}%</div><div class="lbl">Uptime</div></div>
    <div class="rp"><div class="num">${data.incidents.total}</div><div class="lbl">Incidents (${data.incidents.critical}C / ${data.incidents.warning}W / ${data.incidents.info}I)</div></div>
    <div class="rp"><div class="num" style="color:var(--flapping)">${fmtMttr(data.weightedMttr)}</div><div class="lbl">Avg resolve</div></div>`;
}

// ---------- Actions ----------

async function refreshNotifications() {
  try {
    renderNotifications(await getJSON("/api/notifications"));
  } catch (e) {
    console.error(e);
  }
}

async function summarize(signature) {
  if (summarizing.has(signature)) return;
  summarizing.add(signature);
  refreshIncidents();
  try {
    await postJSON(`/api/incidents/${encodeURIComponent(signature)}/summarize`);
  } catch (e) {
    console.error(e);
  } finally {
    summarizing.delete(signature);
    refreshIncidents();
  }
}

async function refreshAll() {
  try {
    const [fleet, incidents, alerts, notifications] = await Promise.all([
      getJSON("/api/fleet"),
      getJSON("/api/incidents"),
      getJSON("/api/alerts"),
      getJSON("/api/notifications"),
    ]);
    renderFleet(fleet);
    renderIncidents(incidents);
    renderRaw(alerts);
    renderNotifications(notifications);
  } catch (e) {
    console.error("refresh failed", e);
  }
}
async function refreshIncidents() {
  try {
    renderIncidents(await getJSON("/api/incidents"));
  } catch (e) {
    console.error(e);
  }
}

// ---------- Wiring ----------

$("#btnSiteOutage").addEventListener("click", async () => {
  const res = await postJSON("/api/simulate/site-outage");
  flash(`Triggered site-wide outage at ${res.site} (${res.affectedCount} APs)`);
  refreshAll();
});
$("#btnFlapping").addEventListener("click", async () => {
  const res = await postJSON("/api/simulate/flapping");
  flash(`Triggered flapping AP at ${res.site}`);
  refreshAll();
});
$("#btnUplink").addEventListener("click", async () => {
  const res = await postJSON("/api/simulate/uplink-failure");
  flash(
    res.triggered === "uplink-restore"
      ? `Restored uplink ${res.switch} at ${res.site} — APs recovering`
      : `Uplink ${res.switch} failed at ${res.site} — ${res.affectedCount} APs dropping as symptoms`,
  );
  refreshAll();
});
$("#toggleRaw").addEventListener("click", () => {
  rawVisible = !rawVisible;
  $("#rawLog").classList.toggle("hidden", !rawVisible);
  $("#rawCollapsedHint").classList.toggle("hidden", rawVisible);
  $("#toggleRaw").textContent = rawVisible ? "hide" : "show";
  refreshAll();
});
$("#siteSelect").addEventListener("change", (e) => {
  selectedSite = e.target.value;
  refreshAll();
});

// WhatsApp alert threshold
$("#thresholdSelect").addEventListener("change", async (e) => {
  await postJSON("/api/settings/threshold", { threshold: e.target.value });
  refreshNotifications();
});

// SLA report — download branded PDF for the selected site
$("#btnReport").addEventListener("click", async () => {
  const site = $("#reportSiteSelect").value;
  // Show a quick preview of the numbers, then build + download the PDF locally.
  try {
    renderReportPreview(await getJSON(`/api/report/${encodeURIComponent(site)}/data`));
    Engine.downloadReport(site); // client-side jsPDF, triggers browser download
  } catch (e) {
    console.error(e);
  }
});

// Monthly scheduling (stub)
$("#btnSchedule").addEventListener("click", async () => {
  const site = $("#reportSiteSelect").value;
  const res = await postJSON(`/api/report/${encodeURIComponent(site)}/schedule`);
  const el = $("#scheduleMsg");
  el.textContent = `✓ Monthly report scheduled for ${site} (demo stub — no real cron).`;
  setTimeout(() => (el.textContent.includes(site)) && (el.textContent = ""), 6000);
});

function flash(msg) {
  const el = $("#demoMsg");
  el.textContent = msg;
  setTimeout(() => (el.textContent === msg) && (el.textContent = ""), 6000);
}

// ---------- Formatters ----------
function fmtTime(iso) { return new Date(iso).toLocaleTimeString([], { hour12: false }); }
function fmtAgo(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
function fmtMttr(m) {
  if (!m) return "—";
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
function fmtUptime(sec) {
  if (sec < 60) return `${sec}s`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

// ---------- Tabs ----------
function activateTab(name) {
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tab === name),
  );
  document.querySelectorAll(".tabpanel").forEach((p) =>
    p.classList.toggle("active", p.id === `tab-${name}`),
  );
  // Jump to top of the panel so the switch feels clean.
  window.scrollTo({ top: 0, behavior: "smooth" });
}
document.querySelectorAll(".tab").forEach((t) =>
  t.addEventListener("click", () => activateTab(t.dataset.tab)),
);
// A WhatsApp "View" link points at an incident on the Operations tab — make
// sure that tab is active when such a link is followed. Incident ids contain
// ':' and '|' (CSS-invalid), so use getElementById, not querySelector.
function jumpToIncident() {
  const raw = location.hash.slice(1);
  if (!raw) return;
  activateTab("ops");
  const id = decodeURIComponent(raw);
  const el = document.getElementById(id);
  if (el) {
    document.querySelectorAll(".incident.jumped").forEach((n) => n.classList.remove("jumped"));
    // reflow so the animation re-triggers on repeat clicks
    void el.offsetWidth;
    el.classList.add("jumped");
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}
window.addEventListener("hashchange", jumpToIncident);

// ---------- Boot ----------
refreshAll();
setInterval(refreshAll, 5000); // poll like a real NOC dashboard
