// LLM-generated plain-language incident summaries.
//
// Uses the official Anthropic SDK (@anthropic-ai/sdk). The brief explicitly
// specifies claude-sonnet-4-6 for this engineer-facing summary feature, so we
// honor that model choice.
//
// If ANTHROPIC_API_KEY is not set, we fall back to a deterministic rule-based
// summary so the demo still runs (and never crashes) during a pitch.

import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-sonnet-4-6";

const hasKey = Boolean(process.env.ANTHROPIC_API_KEY);
const client = hasKey ? new Anthropic() : null;

export function llmEnabled() {
  return hasKey;
}

// Reduce an incident to just the fields the model needs — keeps the prompt
// tight and the output engineer-focused, not chatty.
function toIncidentData(incident) {
  return {
    site: incident.site,
    scope: incident.kind === "site" ? "site-wide" : "single-device",
    severity: incident.severity,
    affectedDevices: incident.devices.map((d) => ({
      name: d.name,
      vendor: d.vendor,
      status: d.status,
    })),
    vendors: incident.vendors,
    deviceCount: incident.deviceCount,
    rawAlertCount: incident.alertCount,
    statusPattern: incident.pattern,
    firstSeen: incident.firstSeen,
    lastSeen: incident.lastSeen,
  };
}

const PROMPT = (incidentData) =>
  `You are assisting a network engineer monitoring a multi-vendor wireless fleet (Aruba, Cisco, Fortinet). ` +
  `Given this grouped incident data, write:\n` +
  `(1) a 1-2 sentence plain-language summary of what is happening and the most likely root cause, and\n` +
  `(2) one concrete suggested troubleshooting step.\n` +
  `Be concise and technical, not generic. When many APs at one site fail together, prefer a shared-cause hypothesis ` +
  `(uplink, switch, PoE, power) over individual AP failure.\n\n` +
  `Respond as JSON with exactly these keys: {"summary": string, "suggestedAction": string}.\n\n` +
  `Incident data: ${JSON.stringify(incidentData)}`;

export async function summarizeIncident(incident) {
  const incidentData = toIncidentData(incident);

  if (!client) {
    return { ...fallbackSummary(incident), source: "fallback" };
  }

  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 300,
      messages: [{ role: "user", content: PROMPT(incidentData) }],
    });

    const text = response.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();

    const parsed = extractJson(text);
    if (parsed?.summary && parsed?.suggestedAction) {
      return { ...parsed, source: "llm" };
    }
    // Model replied but not as clean JSON — surface the raw text usefully.
    return {
      summary: text || fallbackSummary(incident).summary,
      suggestedAction: fallbackSummary(incident).suggestedAction,
      source: "llm",
    };
  } catch (err) {
    console.error("[llm] summary failed, using fallback:", err.message);
    return { ...fallbackSummary(incident), source: "fallback", error: err.message };
  }
}

// Tolerant JSON extraction — models sometimes wrap JSON in prose or fences.
function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

// Deterministic engineer-facing summary when the API isn't available.
function fallbackSummary(incident) {
  if (incident.kind === "site") {
    const vendors = incident.vendors.join(", ");
    const offline = incident.devices.filter((d) => d.status === "offline").length;
    const multiVendor = incident.vendors.length > 1;
    const summary =
      `${incident.deviceCount} APs at ${incident.site} are down or unstable at once` +
      (multiVendor ? ` across ${vendors}` : ` (${vendors})`) +
      `. Simultaneous multi-AP failure points to a shared cause (uplink, switch, or power) rather than individual AP faults.`;
    const suggestedAction = offline
      ? `Check the switch / PoE and uplink feeding ${incident.site} before swapping any AP hardware.`
      : `Inspect the shared uplink and switch port utilization at ${incident.site}; correlate with recent config or power events.`;
    return { summary, suggestedAction };
  }

  const d = incident.devices[0];
  const flapping = incident.title.includes("flapping");
  const summary = flapping
    ? `${d.name} (${d.vendor}) is flapping repeatedly — ${incident.alertCount} up/down events were rolled into one incident. Likely a marginal uplink, PoE, or RF/channel issue on this single AP.`
    : `${d.name} (${d.vendor}) is ${d.status}. Isolated to one AP, so an AP-local cause is most likely.`;
  const suggestedAction = flapping
    ? `Check the PoE injector / switch port and cable for ${d.name}; review channel utilization before replacing the AP.`
    : `Verify power and switch-port link state for ${d.name}; re-seat or reboot before RMA.`;
  return { summary, suggestedAction };
}
