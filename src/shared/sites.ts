// Pure helpers for blocked-site entries. No chrome.* calls, so they can be unit tested
// in Node (see tests/sites.test.mjs).

const PROTOCOL = /^[a-z][a-z0-9+.-]*:\/\//;
/** One DNS label: a-z, 0-9 and hyphens, not starting or ending with a hyphen. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Turns whatever the user typed into a bare hostname, or null if it isn't a
 * plausible one. Strips protocol, path, query, hash, port and a leading "www.".
 *
 *   normalizeSite("https://www.YouTube.com/watch?v=1") // "youtube.com"
 *   normalizeSite("m.youtube.com:443")                 // "m.youtube.com"
 *   normalizeSite("reddit")                            // null (no dot)
 *   normalizeSite("<b>x</b>.com")                      // null
 *
 * Internationalized names must be typed in their punycode form (xn--...).
 */
export function normalizeSite(input: string): string | null {
  let host = input.trim().toLowerCase().replace(PROTOCOL, "");
  host = host.split(/[/?#]/, 1)[0] ?? "";
  host = host.replace(/:\d*$/, "");
  if (host.startsWith("www.")) host = host.slice("www.".length);

  return isPlausibleHostname(host) ? host : null;
}

function isPlausibleHostname(host: string): boolean {
  if (host.length > 253 || !host.includes(".")) return false;
  return host.split(".").every((label) => label.length <= 63 && LABEL.test(label));
}

/**
 * True if `hostname` is a blocked site or a subdomain of one.
 *
 *   isBlocked("youtube.com", ["youtube.com"])     // true
 *   isBlocked("www.youtube.com", ["youtube.com"]) // true  (getWebHostname keeps "www.")
 *   isBlocked("m.youtube.com", ["youtube.com"])   // true
 *   isBlocked("notyoutube.com", ["youtube.com"])  // false
 */
export function isBlocked(hostname: string, blockedSites: readonly string[]): boolean {
  return blockedSites.some((site) => hostname === site || hostname.endsWith("." + site));
}
