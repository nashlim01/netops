// Client-side incident summarizer for the static build.
//
// The static (GitHub Pages) build has no server, so it can't safely call the
// Claude API (that needs a key held server-side). It uses the same
// deterministic, engineer-facing fallback summaries the Node app falls back to
// when no ANTHROPIC_API_KEY is set — see src/llm.js `fallbackSummary`.

export function fallbackSummary(incident) {
  if (incident.rootCause) {
    const sw = incident.rootCause;
    const summary =
      `${sw.name} (uplink switch) at ${incident.site} is down, taking ${incident.deviceCount} ` +
      `downstream APs with it. The AP alarms are symptoms of the uplink failure, not independent faults.`;
    const suggestedAction =
      `Restore ${sw.name} first — check its power and upstream connectivity. ` +
      `The ${incident.deviceCount} AP alarms should clear on their own once the uplink is back; don't dispatch on them.`;
    return { summary, suggestedAction };
  }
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
