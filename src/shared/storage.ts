// chrome.storage wrappers used by service-worker.ts and popup.ts
// all state lives in storage, not in variables, because mv3 stops the service worker
// when it's idle. settings go in chrome.storage.local and survive restarts. state that
// only matters for one browser session goes in chrome.storage.session
// each field is its own key so writing one field never overwrites another

import { normalizeSite } from "./sites.js";
import {
  DEFAULT_SESSION_STATE,
  DEFAULT_SETTINGS,
  type SessionState,
  type Settings,
} from "./types.js";

export type AddSiteError = "invalid" | "duplicate";
export type AddSiteResult = { ok: true } | { ok: false; error: AddSiteError };

/** reads all settings. keys that were never stored fall back to DEFAULT_SETTINGS */
export function getSettings(): Promise<Settings> {
  // given an object chrome.storage fills in any missing keys from it
  return chrome.storage.local.get<Settings>(DEFAULT_SETTINGS);
}

/** normalizes raw with normalizeSite and appends it to the blocked list */
export async function addBlockedSite(raw: string): Promise<AddSiteResult> {
  const site = normalizeSite(raw);
  if (site === null) return { ok: false, error: "invalid" };

  const { blockedSites } = await getSettings();
  if (blockedSites.includes(site)) return { ok: false, error: "duplicate" };

  await chrome.storage.local.set<Settings>({ blockedSites: [...blockedSites, site] });
  return { ok: true };
}

/** removes site, an entry exactly as stored. does nothing if it isn't in the list */
export async function removeBlockedSite(site: string): Promise<void> {
  const { blockedSites } = await getSettings();
  if (!blockedSites.includes(site)) return;

  await chrome.storage.local.set<Settings>({
    blockedSites: blockedSites.filter((entry) => entry !== site),
  });
}

/** starts or ends a focus session. writes only focusActive */
export async function setFocusActive(active: boolean): Promise<void> {
  await chrome.storage.local.set<Settings>({ focusActive: active });
}

// ---------- session state in chrome.storage.session ----------
// each helper reads a key, changes it and writes it back. two events at the same moment
// could interleave and lose an update. that's rare and only decides whether one warning
// shows, so there's no locking

/** reads all session state. keys that were never stored fall back to DEFAULT_SESSION_STATE */
export function getSessionState(): Promise<SessionState> {
  return chrome.storage.session.get<SessionState>(DEFAULT_SESSION_STATE);
}

/**
 * makes tabId the tab "Back to work" returns to. the tab is on a site that isn't
 * blocked so its dismissal ends too
 * the tab stays on the warning list. a warning can still be showing there if its site
 * was removed from the list, and ending the session has to reach it
 */
export async function markTabSafe(tabId: number): Promise<void> {
  const { dismissedHosts } = await getSessionState();
  await chrome.storage.session.set<SessionState>({
    lastSafeTabId: tabId,
    dismissedHosts: omitTab(dismissedHosts, tabId),
  });
}

/** stops warning about hostname in tabId until the tab moves to another host */
export async function recordDismissal(tabId: number, hostname: string): Promise<void> {
  const { dismissedHosts, warningTabIds } = await getSessionState();
  await chrome.storage.session.set<SessionState>({
    dismissedHosts: { ...dismissedHosts, [tabId]: hostname },
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

/** forgets the dismissal recorded for tabId if there is one */
export async function clearDismissal(tabId: number): Promise<void> {
  const { dismissedHosts } = await getSessionState();
  if (!(tabId in dismissedHosts)) return;
  await chrome.storage.session.set<SessionState>({
    dismissedHosts: omitTab(dismissedHosts, tabId),
  });
}

/** records that tabId is showing the warning */
export async function addWarningTab(tabId: number): Promise<void> {
  const { warningTabIds } = await getSessionState();
  if (warningTabIds.includes(tabId)) return;
  await chrome.storage.session.set<SessionState>({ warningTabIds: [...warningTabIds, tabId] });
}

/** records that tabId stopped showing the warning */
export async function removeWarningTab(tabId: number): Promise<void> {
  const { warningTabIds } = await getSessionState();
  if (!warningTabIds.includes(tabId)) return;
  await chrome.storage.session.set<SessionState>({
    warningTabIds: warningTabIds.filter((id) => id !== tabId),
  });
}

/** forgets every warning and dismissal. call when a focus session ends */
export async function clearWarningState(): Promise<void> {
  await chrome.storage.session.set<SessionState>({ warningTabIds: [], dismissedHosts: {} });
}

/** removes everything stored about tabId. call when the tab closes */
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
