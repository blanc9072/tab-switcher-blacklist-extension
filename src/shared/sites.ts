// pure helpers for blocked site entries
// storage.ts uses normalizeSite when the popup adds a site and service-worker.ts uses
// isBlocked to check the active tab. there are no chrome calls here, so
// tests/sites.test.mjs can run these in node

const PROTOCOL = /^[a-z][a-z0-9+.-]*:\/\//;
/** one label between dots. a-z, 0-9 and hyphens, not empty, no hyphen at either end */
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * turns whatever the user typed into a bare hostname, or null if it isn't a plausible
 * one. strips the protocol, path, query, hash, port and a leading "www."
 *
 *   normalizeSite("https://www.YouTube.com/watch?v=1") // "youtube.com"
 *   normalizeSite("m.youtube.com:443")                 // "m.youtube.com"
 *   normalizeSite("reddit")                            // null, no dot
 *   normalizeSite("<b>x</b>.com")                      // null
 *
 * internationalized names have to be typed in punycode, xn--...
 */
export function normalizeSite(input: string): string | null {
  let host = input.trim().toLowerCase().replace(PROTOCOL, "");
  host = host.split(/[/?#]/, 1)[0] ?? "";
  host = host.replace(/:\d*$/, "");
  if (host.startsWith("www.")) host = host.slice("www.".length);

  return isPlausibleHostname(host) ? host : null;
}

function isPlausibleHostname(host: string): boolean {
  return host.includes(".") && host.split(".").every((label) => LABEL.test(label));
}

/**
 * true if hostname is a blocked site or a subdomain of one
 *
 *   isBlocked("youtube.com", ["youtube.com"])     // true
 *   isBlocked("www.youtube.com", ["youtube.com"]) // true, getWebHostname keeps "www."
 *   isBlocked("m.youtube.com", ["youtube.com"])   // true
 *   isBlocked("notyoutube.com", ["youtube.com"])  // false
 */
export function isBlocked(hostname: string, blockedSites: readonly string[]): boolean {
  return blockedSites.some((site) => hostname === site || hostname.endsWith("." + site));
}
