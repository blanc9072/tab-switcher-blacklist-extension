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

// TODO(milestone 6): messages the service worker sends to the content script.
