// White-label branding config for SLA reports.
//
// DEMO PLACEHOLDER — clearly swappable per end-client. Replace these values
// (or load them per-client from a DB/config) with the client's own logo,
// colors, and company name. No EastStar / networking-company branding is
// hard-coded here on purpose.

export const branding = {
  companyName: "Acme Retail Group", // placeholder end-client
  reportTitle: "Network SLA & Uptime Report",
  // No real logo asset shipped — we render a simple monogram tile from this.
  logoText: "ARG",
  colors: {
    primary: "#2f5fd0", // header / accents
    accent: "#2fbf71",
    text: "#1a2233",
    muted: "#6b7589",
    critical: "#ef4d4d",
    warning: "#f5a623",
    info: "#4f8cff",
    rule: "#d8dee9",
  },
  footer: "Confidential - prepared for the named client. Powered by N-Base (demo).",
};
