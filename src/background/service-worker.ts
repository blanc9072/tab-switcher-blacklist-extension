// Background service worker (Manifest V3).
//
// Chrome stops this worker when it is idle and starts it again for each event, so:
//   - register every chrome.* listener synchronously at the top level of this file,
//     so the listener exists when Chrome wakes the worker to deliver an event;
//   - never keep state in module-level variables; persist it in chrome.storage.

import { isBlocked } from "../shared/sites.js";
import {
  addWarningTab,
  clearDismissal,
  forgetTab,
  getSessionState,
  getSettings,
  markTabSafe,
  recordDismissal,
  removeWarningTab,
} from "../shared/storage.js";
import {
  DEFAULT_SETTINGS,
  type OverlayCommand,
  type OverlayEvent,
  type Settings,
} from "../shared/types.js";
import { getWebHostname } from "../shared/url.js";

const LOG_PREFIX = "[Tab Switcher Blacklist]";
/** Path of the compiled content script, relative to the extension root. */
const OVERLAY_SCRIPT = "content/overlay.js";
/** The overlay runs only in a tab's top frame, whose frame ID is always 0. */
const TOP_FRAME = 0;

/** What made the active tab change. Used only for logging. */
type SwitchTrigger = "tab-activated" | "window-focused" | "navigated";

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(LOG_PREFIX, "onInstalled, reason:", details.reason);

  // Seed defaults on first install only. Updates, including reloading the unpacked
  // extension, report "update" and must keep the user's stored settings.
  if (details.reason !== "install") return;
  try {
    await chrome.storage.local.set<Settings>(DEFAULT_SETTINGS);
  } catch (error) {
    console.error(LOG_PREFIX, "couldn't save default settings:", error);
  }
});

// ---------- Events that may change the tab the user is looking at ----------

// The user switched to a different tab within a window.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await checkActiveTab(tab, "tab-activated");
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't read activated tab ${tabId}:`, error);
  }
});

// The user switched to a different Chrome window. WINDOW_ID_NONE means focus left
// Chrome altogether (another app, or briefly between windows on some platforms).
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab) await checkActiveTab(tab, "window-focused");
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't read active tab of window ${windowId}:`, error);
  }
});

// The active tab moved to a new URL. This also fires for in-page navigation on
// single-page apps like YouTube and Reddit. changeInfo.url is only reported when the
// extension has the "tabs" permission or host permissions for the page.
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url === undefined || !tab.active) return;
  void checkActiveTab(tab, "navigated");
});

// Tab IDs aren't reused within a browser session, but drop what we stored about a
// closed tab so the session lists don't grow.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    await forgetTab(tabId);
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't clear stored state for closed tab ${tabId}:`, error);
  }
});

// ---------- Clicks on the overlay's buttons ----------

// The tab always comes from sender.tab, which Chrome fills in for content scripts.
// Never trust a tab ID in the message body. Messages without sender.tab didn't come
// from a page, so they aren't for this listener.
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined || !isOverlayEvent(message)) return false;

  void handleOverlayEvent(message, tabId).then(() => sendResponse({ ok: true }));
  return true; // keep the channel open: the response is sent after the async work
});

function isOverlayEvent(value: unknown): value is OverlayEvent {
  if (typeof value !== "object" || value === null) return false;
  const { type, hostname } = value as { type?: unknown; hostname?: unknown };
  return type === "BACK_TO_WORK" || (type === "DISMISSED" && typeof hostname === "string");
}

/** Never throws. */
async function handleOverlayEvent(event: OverlayEvent, tabId: number): Promise<void> {
  try {
    if (event.type === "BACK_TO_WORK") {
      await backToWork(tabId);
    } else {
      await recordDismissal(tabId, event.hostname);
      console.log(LOG_PREFIX, `tab ${tabId}: warning for ${event.hostname} dismissed`);
    }
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't handle ${event.type} from tab ${tabId}:`, error);
  }
}

/**
 * Hides the warning in `tabId` and switches to the last tab that wasn't on a blocked
 * site. Never closes the blocked tab: switching back to it later warns again.
 */
async function backToWork(tabId: number): Promise<void> {
  await hideWarningInTab(tabId);

  const { lastSafeTabId } = await getSessionState();
  if (lastSafeTabId === null) {
    console.log(LOG_PREFIX, `tab ${tabId}: back to work, but no earlier safe tab to return to`);
    return;
  }

  let safeTab: chrome.tabs.Tab | undefined;
  try {
    safeTab = await chrome.tabs.update(lastSafeTabId, { active: true });
  } catch {
    console.log(LOG_PREFIX, `tab ${tabId}: back to work, but safe tab ${lastSafeTabId} is gone`);
    return;
  }
  // The safe tab may be in another window; bring that window to the front too.
  if (safeTab) await chrome.windows.update(safeTab.windowId, { focused: true });
  console.log(LOG_PREFIX, `tab ${tabId}: back to work, switched to tab ${lastSafeTabId}`);
}

// ---------- Checking the active tab ----------

/**
 * Called whenever the tab the user is looking at may have changed. Shows the warning
 * if a focus session is running and the tab is on a blocked site. Never throws.
 */
async function checkActiveTab(tab: chrome.tabs.Tab, trigger: SwitchTrigger): Promise<void> {
  const hostname = getWebHostname(tab.url);
  console.log(
    LOG_PREFIX,
    `${trigger}: tab ${tab.id} ->`,
    hostname ?? `(not a web page: ${tab.url || "no URL yet"})`,
  );
  const tabId = tab.id;
  if (hostname === null || tabId === undefined) return;

  try {
    const { focusActive, blockedSites } = await getSettings();
    // TODO(milestone 7): the popup toggle will set focusActive. Until then, run
    // `await chrome.storage.local.set({ focusActive: true })` in this worker's console.
    if (!focusActive) return;

    if (!isBlocked(hostname, blockedSites)) {
      await markTabSafe(tabId); // also clears the tab's dismissal and warning entry
      return;
    }

    // A dismissal lasts only while the tab stays on that host. Moving to a different
    // blocked host ends it too, so going there and back warns again.
    const dismissed: string | undefined = (await getSessionState()).dismissedHosts[tabId];
    if (dismissed === hostname) {
      console.log(LOG_PREFIX, `tab ${tabId}: ${hostname} was dismissed, not warning`);
      return;
    }
    if (dismissed !== undefined) await clearDismissal(tabId);

    await showWarningInTab(tabId, hostname);
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't check tab ${tabId}:`, error);
  }
}

// ---------- Talking to the overlay ----------

/**
 * Shows the warning in `tabId`. If the page already has a working overlay script (from
 * an earlier warning on this page), SHOW_WARNING alone is enough; it's idempotent.
 * Otherwise inject the script first. A page holding a dead copy from before an
 * extension reload takes the inject path, and the new copy replaces the old one.
 */
async function showWarningInTab(tabId: number, hostname: string): Promise<void> {
  const command: OverlayCommand = { type: "SHOW_WARNING", hostname };
  try {
    if (!(await trySendToOverlay(tabId, command))) {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [TOP_FRAME] },
        files: [OVERLAY_SCRIPT],
      });
      await chrome.tabs.sendMessage(tabId, command, { frameId: TOP_FRAME });
    }
  } catch (error) {
    // For example, Chrome doesn't allow scripts on the Chrome Web Store, or the page
    // navigated away mid-injection.
    console.warn(LOG_PREFIX, `couldn't show the warning in tab ${tabId}:`, error);
    return;
  }
  console.log(LOG_PREFIX, `tab ${tabId}: warning shown for ${hostname}`);
  await addWarningTab(tabId);
}

// TODO(milestone 7): call this for every warningTabIds entry when focus turns off.
/** Tells the overlay in `tabId` to hide, and takes the tab off the warning list. */
async function hideWarningInTab(tabId: number): Promise<void> {
  await trySendToOverlay(tabId, { type: "HIDE_WARNING" });
  await removeWarningTab(tabId);
}

/**
 * Sends `command` to the overlay in the tab's top frame. Resolves false instead of
 * throwing when nothing answers: the script isn't in this page, or only a dead copy
 * from before an extension reload is.
 */
async function trySendToOverlay(tabId: number, command: OverlayCommand): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, command, { frameId: TOP_FRAME });
    return true;
  } catch {
    return false;
  }
}
