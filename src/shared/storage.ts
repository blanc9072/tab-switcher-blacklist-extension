// chrome.storage.local wrappers for the extension's settings. Each Settings field is
// stored under its own key, so writing one field never overwrites another.

import { normalizeSite } from "./sites.js";
import { DEFAULT_SETTINGS, type Settings } from "./types.js";

export type AddSiteError = "invalid" | "duplicate";
export type AddSiteResult = { ok: true } | { ok: false; error: AddSiteError };

/** Reads all settings. Keys that were never stored fall back to DEFAULT_SETTINGS. */
export function getSettings(): Promise<Settings> {
  // Given an object, chrome.storage fills in any missing keys from it.
  return chrome.storage.local.get<Settings>(DEFAULT_SETTINGS);
}

/** Normalizes `raw` with normalizeSite() and appends it to the blocked list. */
export async function addBlockedSite(raw: string): Promise<AddSiteResult> {
  const site = normalizeSite(raw);
  if (site === null) return { ok: false, error: "invalid" };

  const { blockedSites } = await getSettings();
  if (blockedSites.includes(site)) return { ok: false, error: "duplicate" };

  await chrome.storage.local.set<Settings>({ blockedSites: [...blockedSites, site] });
  return { ok: true };
}

/** Removes `site` (an entry exactly as stored). Does nothing if it isn't in the list. */
export async function removeBlockedSite(site: string): Promise<void> {
  const { blockedSites } = await getSettings();
  if (!blockedSites.includes(site)) return;

  await chrome.storage.local.set<Settings>({
    blockedSites: blockedSites.filter((entry) => entry !== site),
  });
}
