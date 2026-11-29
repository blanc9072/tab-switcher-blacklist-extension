// Types and defaults shared across the extension. The service worker and popup can
// import this file; the content script can't (see the note in content/overlay.ts).

/** Everything the extension stores. Each field is its own key in chrome.storage.local. */
export interface Settings {
  /** Normalized hostnames such as "youtube.com" (see normalizeSite in sites.ts). */
  blockedSites: string[];
  /** Whether a focus session is running. */
  focusActive: boolean;
  /** When the current focus session started (ms since the epoch), or null. */
  focusStartedAt: number | null;
}

export const DEFAULT_SETTINGS: Settings = {
  blockedSites: ["youtube.com", "instagram.com", "reddit.com"],
  focusActive: false,
  focusStartedAt: null,
};

/**
 * Per-browser-session state, kept in chrome.storage.session. Each field is its own key.
 * Chrome clears it when the browser quits and when the extension is reloaded or updated.
 * Tab IDs are only meaningful within one browser session, so that's the right lifetime.
 */
export interface SessionState {
  /** The last active tab that wasn't on a blocked site. "Back to work" returns to it. */
  lastSafeTabId: number | null;
  /** Hostname whose warning the user dismissed, keyed by tab ID. */
  dismissedHosts: Record<string, string>;
  /** Tabs that were told to show the warning and haven't hidden it yet. */
  warningTabIds: number[];
}

export const DEFAULT_SESSION_STATE: SessionState = {
  lastSafeTabId: null,
  dismissedHosts: {},
  warningTabIds: [],
};

// Messages between the service worker and content/overlay.ts. The overlay can't import
// this file, so it declares its own copy of these types: keep the two in sync.

/** Sent by the service worker to the overlay with chrome.tabs.sendMessage. */
export type OverlayCommand = { type: "SHOW_WARNING"; hostname: string } | { type: "HIDE_WARNING" };

/** Sent by the overlay to the service worker with chrome.runtime.sendMessage. */
export type OverlayEvent = { type: "BACK_TO_WORK" } | { type: "DISMISSED"; hostname: string };
