# N-Base — Multi-Vendor Network Operations Dashboard (Demo Prototype)

A working demo prototype of a network operations monitoring dashboard for a
networking/MSP client. It **simulates** a live multi-vendor wireless fleet
(Aruba, Cisco, Fortinet) using mock data — there are **no live controller API
connections** — and demonstrates the two differentiators that sell the project:

1. **Smart alert grouping with root-cause correlation** — a flood of raw alerts
   is correlated into a small number of grouped incidents (rule-based, Phase 1
   logic). Each site has a mock uplink switch as a dependency layer: when it
   fails, the dashboard raises **one root-cause incident** ("uplink down") with
   the AP alarms nested as suppressed symptoms — instead of N peer alerts.
2. **LLM-generated plain-language summaries** — each incident gets a concise,
   engineer-facing summary + a concrete suggested next step, via the Claude API.

Plus two add-on features:

3. **White-labelled SLA / uptime reports** — branded, downloadable PDF per
   end-client site (uptime %, grouped incidents by severity, avg
   time-to-resolution, SLA device coverage).
4. **Simulated WhatsApp critical alerts** — Critical incidents push a mock
   WhatsApp message (rendered as a phone bubble in the UI), with a configurable
   severity threshold.

Single deployable Express app. No database — in-memory state only.

## Quick start

```bash
cd N-Base
npm install
cp .env.example .env      # optional: add ANTHROPIC_API_KEY for live AI summaries
npm start
# → http://localhost:3000
```

The app runs **without an API key** in fallback mode (deterministic rule-based
summaries) so it never breaks mid-pitch. Add `ANTHROPIC_API_KEY` to `.env` to
switch on live Claude summaries — the badge in the top bar shows which mode
you're in (`AI: live` vs `AI: fallback`).

## Two ways to run it

N-Base ships in two forms from one repo:

| | Node app (`server.js` + `public/`) | Static build (`docs/`) |
|---|---|---|
| Runtime | Node/Express server | Browser only — no server |
| Data/logic | On the server, polled via REST | Ported into the browser (`docs/engine.js`) |
| Live Claude summaries | Yes (with `ANTHROPIC_API_KEY`) | No — rule-based summaries only (no server to hold a key) |
| SLA PDF | server-side `pdfkit` | client-side `jsPDF` (CDN) |
| Deploy target | Render / Railway / Fly / any Node host | **GitHub Pages** or any static host |

The static build is a genuine port — the mock fleet, alert grouping, incident
correlation, and WhatsApp simulation all run client-side, so it's a fully
interactive demo you can share as a plain link. All data is mock, so nothing is
lost except the *live* LLM call (the summaries fall back to the same rule-based
text the Node app uses without a key).

### Deploy the static build to GitHub Pages

The static build lives in `docs/`. To publish it:

1. Push this repo to GitHub (already done).
2. On GitHub: **Settings → Pages → Build and deployment → Source: "Deploy from a
   branch"**, then pick **branch `main`** and **folder `/docs`**. Save.
3. Wait ~1 minute; your demo is live at
   `https://<username>.github.io/<repo>/` (e.g.
   `https://nashlim01.github.io/netops/`).

To preview `docs/` locally without the Node server:
`npx serve docs` (any static file server works).

## Layout

The dashboard is split into two tabs, with a global **Demo Controls** bar above
them (so scenarios can be triggered from either tab):

- **Fleet Health** — stat cards, overall-health donut, site × vendor matrix,
  device wall, and site drill-down.
- **Operations** — grouped incidents (+ AI summaries), raw alert log, simulated
  WhatsApp alerts, and SLA reports. The tab shows a badge with the active
  incident count (red if any Critical).

A WhatsApp alert's "View" link deep-links to the Operations tab and highlights
the referenced incident.

## Demo script (the "wow moment")

During a live pitch, use the **Demo Controls** panel — don't rely on random
simulation:

1. **⚡ Simulate site-wide outage** — knocks 3–5 APs across vendors at one site
   offline/flapping at once. Watch the raw alert count jump while the Incidents
   panel shows **one** grouped "site-wide outage" incident, and the AI summary
   hypothesizes a shared cause (uplink/switch/power) with a next step.
2. **📶 Simulate flapping AP** — pushes repeated up/down events on one AP. The
   raw log fills with duplicates; the incident view rolls them into **one**
   deduped incident ("N events, deduped").
3. **🔌 Simulate uplink failure** — the strongest moment. Kills a site's uplink
   switch: every AP behind it drops, the raw log floods, but the Incidents panel
   shows **one critical root-cause incident** — "Uplink failure at Site X" with a
   ROOT CAUSE badge on the switch and all AP alarms nested as suppressed
   symptoms. The AI summary tells the engineer to restore the switch and *not*
   dispatch on the APs. The button then flips to **🔧 Restore uplink** — click it
   to bring the site back and watch the incident clear.
4. **⬇ Generate SLA Report (PDF)** — pick a site and download its branded PDF
   report. **📅 Schedule monthly** demonstrates the (stubbed) scheduling concept.

Toggle **Raw Alert Log → show** to demonstrate the before/after value of
grouping live. Critical incidents (site outage, uplink failure) also fire a
**simulated WhatsApp alert** (phone bubble) that leads with the root cause.

## How it works

| Module | Responsibility |
|---|---|
| `src/mockData.js` | Generates the fleet and evolves device states over time (flaps, drops, recoveries). Also defines the canned demo scenarios. |
| `src/grouping.js` | Rule-based incident grouping: site-level correlation, time-window flap dedup, severity bucketing. |
| `src/llm.js` | Calls Claude (`claude-sonnet-4-6`) for the incident summary + suggested action, with a deterministic fallback. |
| `src/slaReport.js` | Builds the (mocked) SLA dataset per site and renders the branded PDF via `pdfkit`. |
| `src/branding.js` | Swappable white-label branding config (placeholder client logo/colors). |
| `src/notifications.js` | Simulated WhatsApp alert builder + threshold logic (Notifier). |
| `server.js` | Express app: simulated polling loop, REST API, canned-scenario endpoints, summary caching, report + notification endpoints. |
| `public/` | Plain HTML/CSS/JS dashboard, polls every 5s (no build step). |

### Grouping rules (Phase 1)

- **Root-cause correlation** — each site has a mock uplink switch (`*-SW-01`)
  as a dependency layer. While it's down: the site's incident is promoted to a
  single critical root-cause incident (APs = symptoms), downstream APs are
  frozen (they can't "recover" behind a dead uplink), and the incident persists
  past the correlation window until the uplink is restored. Alerts for devices
  that have since recovered no longer form incidents.
- **Site-level grouping** — 2+ APs down/flapping/degraded at the same site
  within a 5-minute window → one site incident (critical if 2+ offline).
- **Time-window correlation** — repeated flap events on the same device within
  5 minutes are rolled into one incident with an occurrence count.
- **Severity bucketing** — critical (site-wide outage) > warning (single
  degraded/flapping) > info (recovery).

### API

| Endpoint | Description |
|---|---|
| `GET /api/fleet` | Fleet health summary + full device list |
| `GET /api/alerts` | Raw alert log (the "before grouping" stream) |
| `GET /api/incidents` | Grouped incidents (+ cached AI summaries) |
| `POST /api/incidents/:signature/summarize` | Generate/return the AI summary for one incident |
| `POST /api/simulate/site-outage` | Trigger a deterministic site-wide outage |
| `POST /api/simulate/flapping` | Trigger a deterministic flapping AP |
| `GET /api/report/:site` | Download the branded SLA PDF for a site |
| `GET /api/report/:site/data` | Report figures as JSON (UI preview) |
| `POST /api/report/:site/schedule` | Monthly scheduling **stub** (no real cron) |
| `GET /api/notifications` | Recent simulated WhatsApp messages + current threshold |
| `POST /api/settings/threshold` | Set alert threshold (`critical` / `warning` / `all`) |

## SLA reports & WhatsApp alerts (add-on features)

- **SLA PDF** — `src/slaReport.js` generates a one-page branded PDF with `pdfkit`.
  Figures (uptime, monthly incident counts, MTTR) are **simulated** and seeded by
  site name so they stay consistent across regenerations. Branding lives in
  `src/branding.js` as a clearly-labelled placeholder — swap `companyName`,
  `logoText`, and `colors` per end-client (or load per-client at runtime).
  Monthly scheduling is presented in the UI but stubbed server-side.
- **WhatsApp alerts** — mirrors EastStar ReportBot's Twilio WhatsApp delivery
  pattern but **fully simulated** (no Twilio account/number). When a grouped
  incident meets the configured severity threshold, `src/notifications.js` builds
  the exact message an engineer would receive (site, what's down, link back to the
  incident) and the UI renders it as a WhatsApp phone bubble. The threshold toggle
  (Critical only / Critical + Warning / All) is configurable even though sending is
  mocked. The "View" link deep-links to and highlights the incident card.

## Explicitly out of scope (per brief)

- Real vendor API integrations (Aruba Central, Cisco Meraki/DNA, FortiManager) — mocked only.
- RAG / ticket-history retrieval — direct LLM summarization only.
- Persistent database / multi-user auth — single demo instance.
- Mobile-first design — desktop demo (the layout does degrade gracefully on narrow screens).

## Notes on the Claude integration

The brief specified `claude-sonnet-4-6` for the summary feature, and N-Base
honors that. It uses the official `@anthropic-ai/sdk` rather than raw `fetch`
(cleaner auth + error handling), reads the key from `ANTHROPIC_API_KEY`, caps
output at 300 tokens, and asks for structured JSON (`summary` +
`suggestedAction`) with tolerant parsing. Summaries are cached per incident
signature so the API isn't re-hit for an unchanged incident.
