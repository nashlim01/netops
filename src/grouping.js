// Smart alert grouping — Phase 1, rule-based (no ML).
// Turns a flood of raw alerts into a small set of grouped incidents.
//
// Rules:
//  1. Site-level grouping: multiple APs down/flapping/degraded at the same site
//     within a time window collapse into ONE site incident.
//  2. Time-window correlation: repeated flap events on the same device within
//     the window roll into one incident (dedup), counting occurrences.
//  3. Severity bucketing: critical (site-wide outage) > warning (single degraded)
//     > info (recovered).

const SITE_WINDOW_MS = 5 * 60 * 1000; // alerts within 5 min at a site correlate
const DEVICE_WINDOW_MS = 5 * 60 * 1000; // repeated device flaps within 5 min dedup
const SITE_MIN_DEVICES = 2; // 2+ affected APs at a site = a site incident

const ACTIVE_TYPES = new Set(["offline", "flapping", "degraded"]);

// alerts: full raw log (newest or any order). now: Date.
// infra: per-site uplink switches — when one is down, its site's incident is
// promoted to a root-cause incident and the AP alerts become symptoms.
export function groupIncidents(alerts, devices, now = new Date(), infra = []) {
  const nowMs = now.getTime();
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const infraById = new Map(infra.map((i) => [i.id, i]));
  const downInfraBySite = new Map(
    infra.filter((i) => i.status !== "online").map((i) => [i.site, i]),
  );

  // Only consider recent, active (non-recovery) alerts for incident formation.
  // Exception: while a site's uplink is down, keep that site's alerts live past
  // the window — the outage is ongoing even if the alerts have aged.
  // Alerts for devices that have since RECOVERED are dropped: an incident
  // should reflect what is broken now, not what blipped earlier.
  const recent = alerts.filter((a) => {
    if (!ACTIVE_TYPES.has(a.type)) return false;
    const inWindow = nowMs - new Date(a.ts).getTime() <= SITE_WINDOW_MS;
    if (!inWindow && !downInfraBySite.has(a.site)) return false;
    const current = (deviceById.get(a.deviceId) || infraById.get(a.deviceId))?.status;
    return current !== "online";
  });

  // Bucket recent alerts by site.
  const bySite = new Map();
  for (const a of recent) {
    if (!bySite.has(a.site)) bySite.set(a.site, []);
    bySite.get(a.site).push(a);
  }

  const incidents = [];

  for (const [site, siteAlerts] of bySite) {
    const affectedDevices = new Set(siteAlerts.map((a) => a.deviceId));

    if (downInfraBySite.has(site)) {
      // RULE 0 — root-cause incident: the uplink is the cause, APs are symptoms.
      incidents.push(
        buildRootCauseIncident(site, downInfraBySite.get(site), siteAlerts, deviceById),
      );
    } else if (affectedDevices.size >= SITE_MIN_DEVICES) {
      // RULE 1 — site-level incident: one card for the whole site.
      incidents.push(buildSiteIncident(site, siteAlerts, deviceById, nowMs));
    } else {
      // RULE 2 — single-device incident with flap dedup.
      for (const deviceId of affectedDevices) {
        const devAlerts = siteAlerts.filter((a) => a.deviceId === deviceId);
        incidents.push(buildDeviceIncident(site, devAlerts, deviceById, nowMs));
      }
    }
  }

  // Sort critical first, then by most-recent activity.
  const sevRank = { critical: 0, warning: 1, info: 2 };
  incidents.sort(
    (a, b) =>
      sevRank[a.severity] - sevRank[b.severity] ||
      new Date(b.lastSeen) - new Date(a.lastSeen),
  );

  return incidents;
}

// Root-cause incident: one card where the uplink switch is the CAUSE and the
// AP alerts at the site are nested as SYMPTOMS — instead of N peer alerts.
function buildRootCauseIncident(site, sw, siteAlerts, deviceById) {
  const apAlerts = siteAlerts.filter((a) => !a.infra);
  const symptoms = [...new Set(apAlerts.map((a) => a.deviceId))].map((id) => {
    const d = deviceById.get(id);
    const last = apAlerts.filter((a) => a.deviceId === id).at(-1);
    return {
      id,
      name: d?.name || last.deviceName,
      vendor: d?.vendor || last.vendor,
      status: d?.status || last.type,
    };
  });
  const vendors = [...new Set(symptoms.map((d) => d.vendor))];
  const ts = siteAlerts.map((a) => new Date(a.ts).getTime());

  return {
    id: `inc-site-${slug(site)}`,
    kind: "site",
    site,
    severity: "critical",
    title: `Uplink failure at ${site} — ${symptoms.length} APs impacted`,
    rootCause: { id: sw.id, name: sw.name, type: sw.type, vendor: sw.vendor },
    devices: symptoms,
    vendors,
    deviceCount: symptoms.length,
    alertCount: siteAlerts.length,
    rawAlerts: siteAlerts,
    firstSeen: new Date(Math.min(...ts)).toISOString(),
    lastSeen: new Date(Math.max(...ts)).toISOString(),
    pattern:
      `Uplink switch ${sw.name} is down; ${symptoms.length} downstream APs ` +
      `(${vendors.join(", ")}) unreachable as a consequence — symptoms, not independent failures.`,
  };
}

function buildSiteIncident(site, siteAlerts, deviceById, nowMs) {
  const devices = [...new Set(siteAlerts.map((a) => a.deviceId))].map((id) => {
    const d = deviceById.get(id);
    const last = siteAlerts.filter((a) => a.deviceId === id).at(-1);
    return {
      id,
      name: d?.name || last.deviceName,
      vendor: d?.vendor || last.vendor,
      status: d?.status || last.type,
    };
  });

  const offlineCount = devices.filter((d) => d.status === "offline").length;
  const vendors = [...new Set(devices.map((d) => d.vendor))];
  const ts = siteAlerts.map((a) => new Date(a.ts).getTime());
  // Site-wide outage is critical; mixed degradation is warning.
  const severity = offlineCount >= 2 ? "critical" : "warning";

  return {
    id: `inc-site-${slug(site)}`,
    kind: "site",
    site,
    severity,
    title: `${devices.length} APs affected at ${site}`,
    devices,
    vendors,
    deviceCount: devices.length,
    alertCount: siteAlerts.length,
    rawAlerts: siteAlerts,
    firstSeen: new Date(Math.min(...ts)).toISOString(),
    lastSeen: new Date(Math.max(...ts)).toISOString(),
    pattern: summarizePattern(devices),
  };
}

function buildDeviceIncident(site, devAlerts, deviceById, nowMs) {
  const last = devAlerts.at(-1);
  const d = deviceById.get(last.deviceId);
  const status = d?.status || last.type;
  const flapCount = devAlerts.filter((a) => a.type === "flapping").length;
  const ts = devAlerts.map((a) => new Date(a.ts).getTime());

  const severity = status === "offline" ? "critical" : "warning";

  return {
    id: `inc-dev-${last.deviceId}`,
    kind: "device",
    site,
    severity,
    title:
      flapCount > 1
        ? `${last.deviceName} flapping (${flapCount} events, deduped)`
        : `${last.deviceName} ${status}`,
    devices: [{ id: last.deviceId, name: last.deviceName, vendor: last.vendor, status }],
    vendors: [last.vendor],
    deviceCount: 1,
    alertCount: devAlerts.length,
    rawAlerts: devAlerts,
    firstSeen: new Date(Math.min(...ts)).toISOString(),
    lastSeen: new Date(Math.max(...ts)).toISOString(),
    pattern: `${last.deviceName} (${last.vendor}) is ${status}; ${devAlerts.length} raw alert(s) in window.`,
  };
}

function summarizePattern(devices) {
  const byStatus = {};
  for (const d of devices) byStatus[d.status] = (byStatus[d.status] || 0) + 1;
  const parts = Object.entries(byStatus).map(([s, n]) => `${n} ${s}`);
  const vendors = [...new Set(devices.map((d) => d.vendor))].join(", ");
  return `${parts.join(", ")} across ${vendors}.`;
}

function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

// Stable signature used to cache LLM summaries so we don't re-call the API
// for an unchanged incident.
export function incidentSignature(incident) {
  const devs = incident.devices
    .map((d) => `${d.id}:${d.status}`)
    .sort()
    .join("|");
  const rc = incident.rootCause ? `rc-${incident.rootCause.id}::` : "";
  return `${incident.id}::${rc}${incident.severity}::${devs}`;
}

export { SITE_WINDOW_MS, DEVICE_WINDOW_MS };
