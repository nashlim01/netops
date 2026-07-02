// Simulated WhatsApp critical-incident alerts.
//
// Mirrors EastStar's ReportBot delivery pattern (Twilio WhatsApp API) but is
// fully SIMULATED for this demo — no Twilio account, no phone number. Instead
// of actually sending, we build the exact message an engineer would receive and
// store it so the UI can render it as a WhatsApp bubble.

const SEV_RANK = { critical: 0, warning: 1, info: 2 };

// Threshold presets → which severities trigger a (simulated) send.
export const THRESHOLDS = {
  critical: ["critical"],
  warning: ["critical", "warning"],
  all: ["critical", "warning", "info"],
};

const SEV_EMOJI = { critical: "🔴", warning: "🟠", info: "🔵" };

function whatDown(incident) {
  if (incident.rootCause) {
    return `Root cause: uplink ${incident.rootCause.name} down — ${incident.deviceCount} APs offline as symptoms.`;
  }
  if (incident.kind === "site") {
    const offline = incident.devices.filter((d) => d.status === "offline").length;
    const vendors = incident.vendors.join(", ");
    return offline
      ? `${incident.deviceCount} APs down at the site (${vendors}) — likely shared uplink/power.`
      : `${incident.deviceCount} APs unstable (${vendors}).`;
  }
  const d = incident.devices[0];
  return `${d.name} (${d.vendor}) is ${d.status}.`;
}

// Build the message body an engineer would receive on WhatsApp.
export function buildMessage(incident, baseUrl = "") {
  const emoji = SEV_EMOJI[incident.severity] || "⚪";
  const ref = `${baseUrl}/#${incident.signature}`;
  const body =
    `${emoji} *${incident.severity.toUpperCase()}* — ${incident.site}\n` +
    `${whatDown(incident)}\n` +
    `Incident: ${incident.title}\n` +
    `View: ${ref}`;
  return {
    id: `wa-${incident.signature}`,
    signature: incident.signature,
    severity: incident.severity,
    site: incident.site,
    title: incident.title,
    body,
    ref,
    to: "+1 555 0100 (on-call NOC)", // placeholder recipient
    sentAt: new Date().toISOString(),
    simulated: true,
  };
}

// Stateful notifier: tracks which incident signatures have already alerted so
// we don't re-notify the same incident on every poll.
export class Notifier {
  constructor() {
    this.threshold = "critical"; // default: Critical only
    this.log = []; // newest pushed last
    this.notified = new Set(); // signatures already alerted
    this.max = 50;
  }

  setThreshold(key) {
    if (THRESHOLDS[key]) this.threshold = key;
    return this.threshold;
  }

  shouldNotify(severity) {
    return THRESHOLDS[this.threshold].includes(severity);
  }

  // Given freshly grouped incidents, emit simulated sends for any that meet the
  // threshold and haven't been notified yet. Returns the new messages.
  process(incidents, baseUrl = "") {
    const fresh = [];
    for (const inc of incidents) {
      if (!inc.signature) continue;
      if (this.notified.has(inc.signature)) continue;
      if (!this.shouldNotify(inc.severity)) continue;
      const msg = buildMessage(inc, baseUrl);
      this.notified.add(inc.signature);
      this.log.push(msg);
      fresh.push(msg);
    }
    if (this.log.length > this.max) this.log.splice(0, this.log.length - this.max);
    return fresh;
  }

  recent(limit = 20) {
    return [...this.log].reverse().slice(0, limit);
  }
}
