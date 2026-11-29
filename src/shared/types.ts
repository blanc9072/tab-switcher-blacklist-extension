// types and defaults shared by service-worker.ts, popup.ts and storage.ts
// content/overlay.ts can't import this file, see the note at the top of it

/** everything kept in chrome.storage.local, one key per field */
export interface Settings {
  /** normalized hostnames such as "youtube.com", see normalizeSite in sites.ts */
  blockedSites: string[];
  /** whether a focus session is running */
  focusActive: boolean;
}

/** what a fresh install stores */
export const DEFAULT_SETTINGS: Settings = {
  blockedSites: ["youtube.com", "instagram.com", "reddit.com"],
  focusActive: false,
};

/**
 * state for one browser session, kept in chrome.storage.session with one key per field
 * chrome clears it when the browser quits and when the extension reloads or updates
 * tab ids only mean something within one browser session so that's the right lifetime
 */
export interface SessionState {
  /** the last active tab that wasn't on a blocked site. "Back to work" returns to it */
  lastSafeTabId: number | null;
  /** hostname whose warning the user dismissed, keyed by tab id */
  dismissedHosts: Record<string, string>;
  /**
   * tabs that were told to show the warning and haven't hidden it yet. ending the session
   * hides the warning in each one. a tab can stay listed after its page navigates away,
   * which is harmless since the message then finds no overlay
   */
  warningTabIds: number[];
}

export const DEFAULT_SESSION_STATE: SessionState = {
  lastSafeTabId: null,
  dismissedHosts: {},
  warningTabIds: [],
};

// messages between the service worker and content/overlay.ts
// the overlay can't import this file so it declares its own copy. keep the two in sync

/** sent by the service worker to the overlay with chrome.tabs.sendMessage */
export type OverlayCommand = { type: "SHOW_WARNING"; hostname: string } | { type: "HIDE_WARNING" };

/** sent by the overlay to the service worker with chrome.runtime.sendMessage */
export type OverlayEvent = { type: "BACK_TO_WORK" } | { type: "DISMISSED"; hostname: string };
