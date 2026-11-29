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
  clearWarningState,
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
/** Badge colors: the popup's light-theme accent (--color-accent) and on-accent. */
const BADGE_BACKGROUND = "#2251cc";
const BADGE_TEXT = "#ffffff";

/** Why the active tab is being checked. Used only for logging. */
type CheckTrigger =
  | "tab-activated"
  | "window-focused"
  | "navigated"
  | "focus-started"
  | "sites-changed";

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(LOG_PREFIX, "onInstalled, reason:", details.reason);

  // Seed defaults on first install only. Updates, including reloading the unpacked
  // extension, report "update" and must keep the user's stored settings.
  if (details.reason === "install") {
    try {
      await chrome.storage.local.set<Settings>(DEFAULT_SETTINGS);
    } catch (error) {
      console.error(LOG_PREFIX, "couldn't save default settings:", error);
    }
  }
  // Chrome resets the badge when the extension is reloaded or updated.
  await restoreBadge();
});

// A focus session deliberately survives a browser restart, but the badge doesn't.
chrome.runtime.onStartup.addListener(async () => {
  await restoreBadge();
});

// ---------- Focus session ----------

// The popup (or anyone else, such as this worker's console) only writes to storage, and
// this reacts to the change, so storage is the single source of truth.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  const focus: chrome.storage.StorageChange | undefined = changes.focusActive;
  if (focus !== undefined && (focus.oldValue === true) !== (focus.newValue === true)) {
    void (focus.newValue === true ? startFocusSession() : endFocusSession());
  } else if (changes.blockedSites !== undefined) {
    // Adding the site you're on warns right away. Removing a site leaves a warning
    // that's already up; its buttons still work. checkActiveTab() does nothing when
    // no focus session is running.
    void checkCurrentTab("sites-changed");
  }
});

async function startFocusSession(): Promise<void> {
  console.log(LOG_PREFIX, "focus session started");
  await updateBadge(true);
  // Warn right away if the user is already on a blocked site.
  await checkCurrentTab("focus-started");
}

/** Hides every warning on screen and forgets all dismissals. Never throws. */
async function endFocusSession(): Promise<void> {
  console.log(LOG_PREFIX, "focus session ended");
  await updateBadge(false);
  try {
    const { warningTabIds } = await getSessionState();
    // trySendToOverlay() never throws, so a closed tab or a page that no longer answers
    // can't stop the others. Clearing the list once afterwards, rather than per tab
    // with hideWarningInTab(), avoids parallel writes to the same key.
    await Promise.all(
      warningTabIds.map((tabId) => trySendToOverlay(tabId, { type: "HIDE_WARNING" })),
    );
    await clearWarningState();
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't clear warnings at the end of the focus session:", error);
  }
}

/** Shows "ON" on the toolbar icon during a focus session, nothing otherwise. Never throws. */
async function updateBadge(focusActive: boolean): Promise<void> {
  try {
    if (focusActive) {
      // Colors first, so the text never appears in the default color.
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
      await chrome.action.setBadgeTextColor({ color: BADGE_TEXT });
    }
    await chrome.action.setBadgeText({ text: focusActive ? "ON" : "" });
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't update the badge:", error);
  }
}

/** Sets the badge from the stored focusActive. Never throws. */
async function restoreBadge(): Promise<void> {
  try {
    const { focusActive } = await getSettings();
    await updateBadge(focusActive);
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't read settings to restore the badge:", error);
  }
}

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
  if (lastSafeTabId === tabId) {
    // The blocked site was opened in the work tab itself (for example, typed into its
    // address bar), so there's no other tab to switch to. Go back to the previous page
    // instead. If that page is blocked too, the navigation check warns again.
    try {
      await chrome.tabs.goBack(tabId);
      console.log(LOG_PREFIX, `tab ${tabId}: back to work, went back to the previous page`);
    } catch {
      console.log(LOG_PREFIX, `tab ${tabId}: back to work, but there's no previous page`);
    }
    return;
  }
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
async function checkActiveTab(tab: chrome.tabs.Tab, trigger: CheckTrigger): Promise<void> {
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
    if (!focusActive) return;

    if (!isBlocked(hostname, blockedSites)) {
      // A warning can still be up here if its site was just removed from the list.
      // Take it down, since markTabSafe() drops the tab from the warning list and
      // ending the session would no longer reach it.
      if ((await getSessionState()).warningTabIds.includes(tabId)) {
        await trySendToOverlay(tabId, { type: "HIDE_WARNING" });
      }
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

/**
 * Runs checkActiveTab() on the active tab of the last-focused browser window. Never
 * throws. getLastFocused() only considers normal and popup windows by default, so a
 * focused DevTools window (such as this worker's console) is skipped.
 */
async function checkCurrentTab(trigger: CheckTrigger): Promise<void> {
  try {
    const lastWindow = await chrome.windows.getLastFocused({ populate: true });
    const tab = lastWindow.tabs?.find((candidate) => candidate.active);
    if (tab) await checkActiveTab(tab, trigger);
  } catch (error) {
    // Rejects when no browser window is open (possible on macOS).
    console.warn(LOG_PREFIX, "couldn't read the current tab:", error);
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
