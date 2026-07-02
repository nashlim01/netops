// Mock multi-vendor fleet generator + live state evolution.
// No real Aruba/Cisco/Fortinet API calls — everything here is simulated,
// but it's shaped to look and behave like polled controller data.

const VENDORS = ["Aruba", "Cisco", "Fortinet"];

const SITES = [
  "HQ Campus",
  "Riverside Branch",
  "Tanjung Plant",
  "Eastgate Mall",
  "North DC",
  "Harbor Depot",
  "Sentosa Lobby",
];

const STATUSES = ["online", "offline", "flapping", "degraded"];

// Per-status weights used when an AP is allowed to drift on its own.
// Heavily biased toward "online" so a quiet fleet looks healthy.
const DRIFT_WEIGHTS = {
  online: { online: 0.92, degraded: 0.05, flapping: 0.02, offline: 0.01 },
  degraded: { online: 0.55, degraded: 0.3, flapping: 0.1, offline: 0.05 },
  flapping: { online: 0.4, degraded: 0.2, flapping: 0.3, offline: 0.1 },
  offline: { online: 0.45, degraded: 0.1, flapping: 0.1, offline: 0.35 },
};

let seq = 0;
const nextId = (prefix) => `${prefix}-${(++seq).toString().padStart(4, "0")}`;

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pickWeighted(weights) {
  const r = Math.random();
  let acc = 0;
  for (const [key, w] of Object.entries(weights)) {
    acc += w;
    if (r <= acc) return key;
  }
  return Object.keys(weights)[0];
}

function siteCode(site) {
  return site
    .split(" ")
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

// Vendor-flavored device naming so the UI reads like a real mixed fleet.
function deviceName(vendor, site, idx) {
  const prefixes = { Aruba: "AP", Cisco: "CAP", Fortinet: "FAP" };
  return `${siteCode(site)}-${prefixes[vendor]}-${idx.toString().padStart(2, "0")}`;
}

export function createFleet() {
  const devices = [];
  const infra = []; // per-site uplink switches — the dependency layer APs hang off
  // 5–7 sites, each with 3–6 APs per vendor.
  const activeSites = SITES.slice(0, randInt(5, SITES.length));

  for (const site of activeSites) {
    infra.push({
      id: nextId("sw"),
      name: `${siteCode(site)}-SW-01`,
      type: "switch",
      vendor: VENDORS[randInt(0, VENDORS.length - 1)],
      site,
      status: "online",
    });
    for (const vendor of VENDORS) {
      const count = randInt(3, 6);
      for (let i = 1; i <= count; i++) {
        devices.push({
          id: nextId("dev"),
          name: deviceName(vendor, site, i),
          vendor,
          site,
          status: "online",
          clients: randInt(0, 60),
          channelUtil: randInt(5, 45), // % channel utilization
          uptimeSec: randInt(3600, 60 * 60 * 24 * 30),
          lastCheckIn: new Date().toISOString(),
        });
      }
    }
  }
  return { devices, infra, sites: activeSites };
}

// A single tick of "polling": let devices drift, record any change as a raw alert.
// `forced` lets a canned demo scenario push specific devices into a state.
// `onlyForced` skips random drift entirely and only applies the forced
// overrides — used by the rapid flap micro-ticks so they don't perturb the
// rest of the fleet.
// `lockedSites` are sites whose uplink switch is down: their APs are frozen
// (no drift, no spontaneous recovery) until the uplink is restored.
export function evolveFleet(state, { forced = [], onlyForced = false, lockedSites = [] } = {}) {
  const now = new Date();
  const newAlerts = [];

  const forcedById = new Map(forced.map((f) => [f.deviceId, f]));
  const locked = new Set(lockedSites);

  for (const dev of state.devices) {
    const prev = dev.status;
    let next = prev;

    if (forcedById.has(dev.id)) {
      next = forcedById.get(dev.id).status;
    } else if (!onlyForced && !locked.has(dev.site)) {
      // Only ~30% of devices are even considered each tick → calmer fleet.
      if (Math.random() < 0.3) {
        next = pickWeighted(DRIFT_WEIGHTS[prev] || DRIFT_WEIGHTS.online);
      }
    }

    // Update live metrics regardless of state change.
    dev.lastCheckIn = now.toISOString();
    if (next === "online") {
      dev.clients = clamp(dev.clients + randInt(-3, 4), 0, 80);
      dev.channelUtil = clamp(dev.channelUtil + randInt(-5, 6), 1, 95);
      dev.uptimeSec += 5;
    } else if (next === "degraded") {
      dev.channelUtil = clamp(dev.channelUtil + randInt(0, 12), 40, 99);
    } else if (next === "offline") {
      dev.clients = 0;
      dev.uptimeSec = 0;
    }

    if (next !== prev) {
      dev.status = next;
      newAlerts.push(makeAlert(dev, prev, next, now));
    }
  }

  return newAlerts;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function severityFor(prev, next) {
  if (next === "offline") return "critical";
  if (next === "flapping") return "warning";
  if (next === "degraded") return "warning";
  if (next === "online" && prev !== "online") return "info"; // recovery
  return "info";
}

function makeAlert(dev, prev, next, now) {
  const transition = `${prev} → ${next}`;
  const messages = {
    offline: `${dev.name} stopped responding (went offline)`,
    flapping: `${dev.name} is flapping (repeated up/down)`,
    degraded: `${dev.name} degraded — high channel utilization ${dev.channelUtil}%`,
    online: `${dev.name} recovered (back online)`,
  };
  return {
    id: nextId("alert"),
    ts: now.toISOString(),
    deviceId: dev.id,
    deviceName: dev.name,
    vendor: dev.vendor,
    site: dev.site,
    type: next,
    transition,
    severity: severityFor(prev, next),
    message: messages[next] || `${dev.name} ${transition}`,
  };
}

// ---- Canned demo scenarios (deterministic "wow moments" for a live pitch) ----

// Knock several APs at one site offline/flapping at once → site-wide incident.
export function scenarioSiteOutage(state, siteName) {
  const site =
    siteName || pickRandom(state.sites.filter((s) => hasMultipleAps(state, s)));
  const siteDevices = state.devices.filter((d) => d.site === site);
  // Affect 3–5 APs across vendors at this site.
  const affected = shuffle(siteDevices).slice(0, Math.min(5, Math.max(3, randInt(3, 5))));
  return {
    site,
    forced: affected.map((d, i) => ({
      deviceId: d.id,
      // Mix of offline + flapping reads like a shared-uplink/power fault.
      status: i % 2 === 0 ? "offline" : "flapping",
    })),
  };
}

// Make one AP flap repeatedly within the correlation window → dedup demo.
// Prefer a device at a currently-quiet site so the result is a clean
// single-device "flapping (N events, deduped)" incident, not a site incident.
export function scenarioFlappingDevice(state, deviceId) {
  let dev;
  if (deviceId) {
    dev = state.devices.find((d) => d.id === deviceId);
  } else {
    const quietSites = state.sites.filter((s) =>
      state.devices
        .filter((d) => d.site === s)
        .every((d) => d.status === "online"),
    );
    const pool = quietSites.length
      ? state.devices.filter((d) => quietSites.includes(d.site))
      : state.devices.filter((d) => d.status === "online");
    dev = pickRandom(pool.length ? pool : state.devices);
  }
  return {
    site: dev.site,
    deviceId: dev.id,
    forced: [{ deviceId: dev.id, status: "flapping" }],
  };
}

// Kill a site's uplink switch → every AP behind it drops as a SYMPTOM. This is
// the root-cause correlation demo: many raw alerts, one causal incident.
export function scenarioUplinkFailure(state, siteName) {
  const site = siteName || pickRandom(state.sites);
  const sw = state.infra.find((i) => i.site === site);
  const aps = state.devices.filter((d) => d.site === site);
  return {
    site,
    switchId: sw.id,
    // Most APs drop hard; a couple flap as they lose/regain the dead uplink.
    forced: aps.map((d, i) => ({
      deviceId: d.id,
      status: i % 4 === 3 ? "flapping" : "offline",
    })),
  };
}

// State transition + raw alert for an infra device (uplink switch).
export function infraAlert(sw, next, now = new Date()) {
  const prev = sw.status;
  sw.status = next;
  return {
    id: nextId("alert"),
    ts: now.toISOString(),
    deviceId: sw.id,
    deviceName: sw.name,
    vendor: sw.vendor,
    site: sw.site,
    type: next,
    transition: `${prev} → ${next}`,
    severity: next === "offline" ? "critical" : "info",
    infra: true,
    infraType: sw.type,
    message:
      next === "offline"
        ? `${sw.name} (uplink switch) stopped responding at ${sw.site}`
        : `${sw.name} (uplink switch) recovered at ${sw.site}`,
  };
}

function hasMultipleAps(state, site) {
  return state.devices.filter((d) => d.site === site).length >= 3;
}
function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function shuffle(arr) {
  return [...arr].sort(() => Math.random() - 0.5);
}

export { VENDORS, SITES };
