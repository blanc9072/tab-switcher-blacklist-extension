// chrome.storage wrappers: settings in chrome.storage.local, per-browser-session state
// in chrome.storage.session. Each field is stored under its own key, so writing one
// field never overwrites another.

import { normalizeSite } from "./sites.js";
import {
  DEFAULT_SESSION_STATE,
  DEFAULT_SETTINGS,
  type SessionState,
  type Settings,
} from "./types.js";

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

/** Starts or ends a focus session. Writes only focusActive and focusStartedAt. */
export async function setFocusActive(active: boolean): Promise<void> {
  await chrome.storage.local.set<Settings>({
    focusActive: active,
    focusStartedAt: active ? Date.now() : null,
  });
}

// ---------- Session state (chrome.storage.session) ----------
// Each helper reads a key, changes it and writes it back. Two events at the same moment
// could interleave and lose one update; that's rare and only costs a warning showing or
// not, so there is no locking.

/** Reads all session state. Keys that were never stored fall back to DEFAULT_SESSION_STATE. */
export function getSessionState(): Promise<SessionState> {
  return chrome.storage.session.get<SessionState>(DEFAULT_SESSION_STATE);
}

/**
 * Makes `tabId` the tab "Back to work" returns to. The tab is on a site that isn't
 * blocked, so it also drops the tab's dismissal and warning-list entry: a page on
 * another host is a new page, without the old warning.
 */
export async function markTabSafe(tabId: number): Promise<void> {
  const { dismissedHosts, warningTabIds } = await getSessionState();
  await chrome.storage.session.set<SessionState>({
    lastSafeTabId: tabId,
    dismissedHosts: omitTab(dismissedHosts, tabId),
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

/** Stops warning about `hostname` in `tabId` until the tab moves to another host. */
export async function recordDismissal(tabId: number, hostname: string): Promise<void> {
  const { dismissedHosts, warningTabIds } = await getSessionState();
  await chrome.storage.session.set<SessionState>({
    dismissedHosts: { ...dismissedHosts, [tabId]: hostname },
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

/** Forgets the dismissal recorded for `tabId`, if any. */
export async function clearDismissal(tabId: number): Promise<void> {
  const { dismissedHosts } = await getSessionState();
  if (!(tabId in dismissedHosts)) return;
  await chrome.storage.session.set<SessionState>({ dismissedHosts: omitTab(dismissedHosts, tabId) });
}

/** Records that `tabId` is showing the warning. */
export async function addWarningTab(tabId: number): Promise<void> {
  const { warningTabIds } = await getSessionState();
  if (warningTabIds.includes(tabId)) return;
  await chrome.storage.session.set<SessionState>({ warningTabIds: [...warningTabIds, tabId] });
}

/** Records that `tabId` is no longer showing the warning. */
export async function removeWarningTab(tabId: number): Promise<void> {
  const { warningTabIds } = await getSessionState();
  if (!warningTabIds.includes(tabId)) return;
  await chrome.storage.session.set<SessionState>({
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

/** Forgets every warning and dismissal. Call when a focus session ends. */
export async function clearWarningState(): Promise<void> {
  await chrome.storage.session.set<SessionState>({ warningTabIds: [], dismissedHosts: {} });
}

/** Removes everything stored about `tabId`. Call when the tab closes. */
export async function forgetTab(tabId: number): Promise<void> {
  const { lastSafeTabId, dismissedHosts, warningTabIds } = await getSessionState();
  await chrome.storage.session.set<SessionState>({
    lastSafeTabId: lastSafeTabId === tabId ? null : lastSafeTabId,
    dismissedHosts: omitTab(dismissedHosts, tabId),
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

function omitTab(hosts: Record<string, string>, tabId: number): Record<string, string> {
  const rest = { ...hosts };
  delete rest[tabId];
  return rest;
}
