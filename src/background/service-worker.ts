// background service worker
// decides when to warn. it watches tab switches, window switches, navigation and
// storage changes and tells the overlay in the tab to show or hide
//
// how it fits with the other files
//   popup.ts only writes to chrome.storage and this worker reacts to the change
//   shared/storage.ts keeps all state in chrome.storage because mv3 stops this worker
//   when it's idle and module variables are gone when chrome starts it again
//   content/overlay.ts draws the warning. this worker injects it and messages it
//
// every chrome listener is registered at the top level so it exists when chrome wakes
// the worker to deliver an event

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

// tests/e2e waits for these log lines so update the tests if their wording changes
const LOG_PREFIX = "[Tab Switcher Blacklist]";
/** path of the compiled content script relative to the extension root */
const OVERLAY_SCRIPT = "content/overlay.js";
/** the overlay only runs in a tab's top frame and that frame id is always 0 */
const TOP_FRAME = 0;
/** badge colors match the popup's light theme --color-accent and --color-on-accent */
const BADGE_BACKGROUND = "#2251cc";
const BADGE_TEXT = "#ffffff";

/** why the active tab is being checked. only used in logs */
type CheckTrigger = "tab-activated" | "window-focused" | "navigated" | "focus-started";

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(LOG_PREFIX, "onInstalled, reason:", details.reason);

  // seed defaults on first install only
  // updates and reloads of the unpacked extension report "update" and keep the settings
  if (details.reason === "install") {
    try {
      await chrome.storage.local.set<Settings>(DEFAULT_SETTINGS);
    } catch (error) {
      console.error(LOG_PREFIX, "couldn't save default settings:", error);
    }
  }
  // chrome resets the badge when the extension reloads or updates
  await restoreBadge();
});

// a focus session survives a browser restart but the badge doesn't
chrome.runtime.onStartup.addListener(async () => {
  await restoreBadge();
});

// ---------- focus session ----------

// the popup and anything else such as this worker's console only write to storage and
// this reacts to the change, so storage is the single source of truth
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  // edits to the blocked list need nothing here. the next tab switch or page load checks
  // against the new list
  const focus: chrome.storage.StorageChange | undefined = changes.focusActive;
  if (focus !== undefined && (focus.oldValue === true) !== (focus.newValue === true)) {
    void (focus.newValue === true ? startFocusSession() : endFocusSession());
  }
});

async function startFocusSession(): Promise<void> {
  console.log(LOG_PREFIX, "focus session started");
  await updateBadge(true);
  // warn right away if the user is already on a blocked site
  await checkCurrentTab("focus-started");
}

/** hides every warning on screen and forgets all dismissals. never throws */
async function endFocusSession(): Promise<void> {
  console.log(LOG_PREFIX, "focus session ended");
  await updateBadge(false);
  try {
    const { warningTabIds } = await getSessionState();
    // trySendToOverlay never throws so a closed tab can't stop the others
    // the list is cleared once at the end instead of per tab with hideWarningInTab
    // so parallel writes don't race on the same key
    await Promise.all(
      warningTabIds.map((tabId) => trySendToOverlay(tabId, { type: "HIDE_WARNING" })),
    );
    await clearWarningState();
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't clear warnings at the end of the focus session:", error);
  }
}

/** shows "ON" on the toolbar icon during a focus session and nothing otherwise. never throws */
async function updateBadge(focusActive: boolean): Promise<void> {
  try {
    if (focusActive) {
      // colors first so the text never shows in the default color
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
      await chrome.action.setBadgeTextColor({ color: BADGE_TEXT });
    }
    await chrome.action.setBadgeText({ text: focusActive ? "ON" : "" });
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't update the badge:", error);
  }
}

/** sets the badge from the stored focusActive. never throws */
async function restoreBadge(): Promise<void> {
  try {
    const { focusActive } = await getSettings();
    await updateBadge(focusActive);
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't read settings to restore the badge:", error);
  }
}

// ---------- events that may change the tab the user is looking at ----------

// the user switched tabs within a window
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await checkActiveTab(tab, "tab-activated");
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't read activated tab ${tabId}:`, error);
  }
});

// the user switched chrome windows. WINDOW_ID_NONE means focus left chrome for another
// app, or moved briefly between windows on some platforms
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab) await checkActiveTab(tab, "window-focused");
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't read active tab of window ${windowId}:`, error);
  }
});

// the active tab moved to a new url. this also fires for in-page navigation on single
// page apps like youtube and reddit. changeInfo.url is only there when the extension has
// the "tabs" permission or host access to the page
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.url === undefined || !tab.active) return;
  void checkActiveTab(tab, "navigated");
});

// tab ids aren't reused within a browser session but drop what's stored about a closed
// tab so the session lists don't grow
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    await forgetTab(tabId);
  } catch (error) {
    console.warn(LOG_PREFIX, `couldn't clear stored state for closed tab ${tabId}:`, error);
  }
});

// ---------- clicks on the overlay's buttons ----------

// the tab comes from sender.tab, never from the message body. chrome fills sender.tab in
// itself so it can't be faked, while a tab id in the body could point at any tab
// that way a click only ever acts on the tab it came from
// messages without sender.tab didn't come from a page so they aren't for this listener
chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined || !isOverlayEvent(message)) return false;

  void handleOverlayEvent(message, tabId).then(() => sendResponse({ ok: true }));
  return true; // keeps the channel open since the response comes after the async work
});

function isOverlayEvent(value: unknown): value is OverlayEvent {
  if (typeof value !== "object" || value === null) return false;
  const { type, hostname } = value as { type?: unknown; hostname?: unknown };
  return type === "BACK_TO_WORK" || (type === "DISMISSED" && typeof hostname === "string");
}

/** never throws */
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
 * hides the warning in tabId and switches to the last tab that wasn't on a blocked site
 * never closes the blocked tab so switching back to it warns again
 */
async function backToWork(tabId: number): Promise<void> {
  await hideWarningInTab(tabId);

  const { lastSafeTabId } = await getSessionState();
  if (lastSafeTabId === null || lastSafeTabId === tabId) {
    // nowhere else to go, for example the blocked site was typed into the safe tab itself
    // hiding the warning is all there is to do
    console.log(LOG_PREFIX, `tab ${tabId}: back to work, no other safe tab to switch to`);
    return;
  }

  let safeTab: chrome.tabs.Tab | undefined;
  try {
    safeTab = await chrome.tabs.update(lastSafeTabId, { active: true });
  } catch {
    console.log(LOG_PREFIX, `tab ${tabId}: back to work, but safe tab ${lastSafeTabId} is gone`);
    return;
  }
  // the safe tab may be in another window so bring that window to the front too
  if (safeTab) await chrome.windows.update(safeTab.windowId, { focused: true });
  console.log(LOG_PREFIX, `tab ${tabId}: back to work, switched to tab ${lastSafeTabId}`);
}

// ---------- checking the active tab ----------

/**
 * runs whenever the tab the user is looking at may have changed. shows the warning when
 * a focus session is running and the tab is on a blocked site. never throws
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
      // a warning can still be up here if its site was just removed from the list
      // markTabSafe keeps the tab on the warning list so ending the session still hides it
      await markTabSafe(tabId);
      return;
    }

    // a dismissal only lasts while the tab stays on that host
    // moving to another blocked host ends it so going there and back warns again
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
 * runs checkActiveTab on the active tab of the last focused browser window. never throws
 * getLastFocused skips devtools windows by default so this worker's console is ignored
 */
async function checkCurrentTab(trigger: CheckTrigger): Promise<void> {
  try {
    const lastWindow = await chrome.windows.getLastFocused({ populate: true });
    const tab = lastWindow.tabs?.find((candidate) => candidate.active);
    if (tab) await checkActiveTab(tab, trigger);
  } catch (error) {
    // rejects when no browser window is open, which can happen on macos
    console.warn(LOG_PREFIX, "couldn't read the current tab:", error);
  }
}

// ---------- talking to the overlay ----------

/**
 * shows the warning in tabId
 * messages first and injects only when nothing answers. a live copy from an earlier
 * warning on this page keeps the overlay it already has, so there's never a second one
 * and focus stays put. injecting every time would tear the overlay down and rebuild it
 * a dead copy from before an extension reload doesn't answer, so the page takes the
 * inject path and the new copy replaces the old one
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
    // for example chrome blocks scripts on the chrome web store, or the page navigated
    // away during the injection
    console.warn(LOG_PREFIX, `couldn't show the warning in tab ${tabId}:`, error);
    return;
  }
  console.log(LOG_PREFIX, `tab ${tabId}: warning shown for ${hostname}`);
  await addWarningTab(tabId);
}

/** tells the overlay in tabId to hide and takes the tab off the warning list */
async function hideWarningInTab(tabId: number): Promise<void> {
  await trySendToOverlay(tabId, { type: "HIDE_WARNING" });
  await removeWarningTab(tabId);
}

/**
 * sends command to the overlay in the tab's top frame
 * resolves false instead of throwing when nothing answers. either the script isn't in
 * the page or only a dead copy from before an extension reload is
 */
async function trySendToOverlay(tabId: number, command: OverlayCommand): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, command, { frameId: TOP_FRAME });
    return true;
  } catch {
    return false;
  }
}
