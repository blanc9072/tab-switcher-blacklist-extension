// url helper. service-worker.ts uses it to read the hostname of the active tab
// there are no chrome calls here, so tests/sites.test.mjs can run it in node

/**
 * returns the hostname of an http or https url, for example "www.youtube.com", or null
 * for anything that isn't a web page. that covers chrome:// pages, the new tab page,
 * file:// urls, strings that don't parse and a missing url
 */
export function getWebHostname(url: string | undefined): string | null {
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.hostname;
}
