// Popup script, loaded by popup.html as an ES module (after the HTML has parsed).

import {
  addBlockedSite,
  getSettings,
  removeBlockedSite,
  type AddSiteError,
} from "../shared/storage.js";
import { getWebHostname } from "../shared/url.js";

/**
 * Returns the element matching `selector`, checked at runtime to be an instance of
 * `type`. Throws if it is missing or is a different kind of element, so a mismatch
 * between popup.html and this script fails loudly instead of as a null error later.
 */
function getElement<T extends HTMLElement>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    const found = element ? `<${element.tagName.toLowerCase()}>` : "nothing";
    throw new Error(`popup.html: expected ${selector} to be ${type.name}, found ${found}`);
  }
  return element;
}

const elements = {
  sessionToggle: getElement("#session-toggle", HTMLInputElement),
  sessionStatus: getElement("#session-status", HTMLParagraphElement),
  addSiteForm: getElement("#add-site-form", HTMLFormElement),
  siteInput: getElement("#site-input", HTMLInputElement),
  siteError: getElement("#site-error", HTMLParagraphElement),
  siteList: getElement("#site-list", HTMLUListElement),
  emptyState: getElement("#empty-state", HTMLParagraphElement),
};

const ERROR_MESSAGES: Record<AddSiteError, string> = {
  invalid: "Enter a valid site, like youtube.com.",
  duplicate: "That site is already on your list.",
};

// ---------- Blocked site list ----------

elements.addSiteForm.addEventListener("submit", (event) => {
  event.preventDefault(); // handle it here instead of reloading the popup
  void addSite(elements.siteInput.value);
});

elements.siteInput.addEventListener("input", clearError);

// Stay in sync with changes made elsewhere, such as another open popup.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && "blockedSites" in changes) void refreshList();
});

void refreshList();

// TODO(milestone 7): wire elements.sessionToggle and sessionStatus to the focus session.

// ---------- Temporary overlay test hook ----------
// TODO(milestone 6): remove this block (and the dev-tools markup and CSS).

const testWarningButton = getElement("#test-warning", HTMLButtonElement);
const testWarningStatus = getElement("#test-warning-status", HTMLParagraphElement);

testWarningButton.addEventListener("click", () => void showTestWarning());

/** Injects the overlay into the active tab and asks it to show the warning. */
async function showTestWarning(): Promise<void> {
  testWarningStatus.textContent = "";

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // tab.url is only readable for pages the extension has host access to, so chrome://
  // pages and the new tab page end up here without trying to inject.
  const hostname = getWebHostname(tab?.url);
  if (tab?.id === undefined || hostname === null) {
    testWarningStatus.textContent = "Open a regular website to test the warning.";
    return;
  }

  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/overlay.js"] });
  } catch (error) {
    console.warn("[Tab Switcher Blacklist] couldn't inject the overlay:", error);
    testWarningStatus.textContent = "Chrome doesn't let extensions run on this page.";
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SHOW_WARNING", hostname });
  } catch (error) {
    console.warn("[Tab Switcher Blacklist] the overlay didn't respond:", error);
    testWarningStatus.textContent = "The page didn't respond. Reload it and try again.";
    return;
  }

  // Close the popup so focus returns to the page and lands on "Back to work".
  window.close();
}

async function addSite(raw: string): Promise<void> {
  const result = await addBlockedSite(raw);
  if (!result.ok) {
    showError(ERROR_MESSAGES[result.error]);
    elements.siteInput.focus();
    return;
  }
  elements.siteInput.value = "";
  clearError();
  await refreshList();
}

async function removeSite(site: string, index: number): Promise<void> {
  await removeBlockedSite(site);
  await refreshList();

  // The clicked button is gone. Move focus to the item that took its place (or the
  // one before it), or to the input if the list is now empty.
  const buttons = elements.siteList.querySelectorAll("button");
  const next = buttons[Math.min(index, buttons.length - 1)];
  (next ?? elements.siteInput).focus();
}

async function refreshList(): Promise<void> {
  const { blockedSites } = await getSettings();
  renderSites(blockedSites);
}

function renderSites(sites: readonly string[]): void {
  elements.siteList.hidden = sites.length === 0;
  elements.emptyState.hidden = sites.length > 0;

  // Rebuilding replaces every button, which would drop keyboard focus, so skip it
  // when the list on screen already matches.
  const shown = Array.from(elements.siteList.children, (item) => item.getAttribute("data-site"));
  if (shown.length === sites.length && shown.every((site, i) => site === sites[i])) return;

  elements.siteList.replaceChildren(...sites.map(createSiteItem));
}

/** Builds one list item with DOM methods; `site` is only ever set as text. */
function createSiteItem(site: string, index: number): HTMLLIElement {
  const domain = document.createElement("span");
  domain.className = "site-list__domain";
  domain.textContent = site;

  // Visible text "Remove"; screen readers hear "Remove <site>".
  const hiddenName = document.createElement("span");
  hiddenName.className = "visually-hidden";
  hiddenName.textContent = ` ${site}`;

  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "button button--quiet";
  removeButton.append("Remove", hiddenName);
  removeButton.addEventListener("click", () => void removeSite(site, index));

  const item = document.createElement("li");
  item.className = "site-list__item";
  item.dataset.site = site;
  item.append(domain, removeButton);
  return item;
}

function showError(message: string): void {
  elements.siteError.textContent = message;
  elements.siteError.hidden = false;
  elements.siteInput.setAttribute("aria-invalid", "true");
  elements.siteInput.setAttribute("aria-describedby", elements.siteError.id);
}

function clearError(): void {
  elements.siteError.hidden = true;
  elements.siteError.textContent = "";
  elements.siteInput.removeAttribute("aria-invalid");
  elements.siteInput.removeAttribute("aria-describedby");
}
