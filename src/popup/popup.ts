// popup script, loaded by popup.html as an es module after the html has parsed
// it only reads and writes chrome.storage through shared/storage.ts
// service-worker.ts reacts to those writes to start or end a session and to update
// warnings, so the popup never messages the worker

import {
  addBlockedSite,
  getSettings,
  removeBlockedSite,
  setFocusActive,
  type AddSiteError,
  type AddSiteResult,
} from "../shared/storage.js";

/**
 * returns the element matching selector, checked at runtime to be an instance of type
 * throws if it's missing or a different kind of element so a mismatch between popup.html
 * and this script fails loudly instead of as a null error later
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

const LOG_PREFIX = "[Tab Switcher Blacklist]";

const ERROR_MESSAGES: Record<AddSiteError, string> = {
  invalid: "Enter a valid site, like youtube.com.",
  duplicate: "That site is already on your list.",
};

// stay in sync with changes from another open popup, the service worker console or this
// popup's own writes. storage is the single source of truth
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if ("focusActive" in changes) void refreshSession();
  if ("blockedSites" in changes) void refreshSites();
});

// ---------- focus session ----------

elements.sessionToggle.addEventListener("change", () => {
  void toggleSession(elements.sessionToggle.checked);
});

void refreshSession();

async function toggleSession(active: boolean): Promise<void> {
  try {
    await setFocusActive(active);
  } catch (error) {
    console.error(LOG_PREFIX, "couldn't save the focus session:", error);
  }
  // show what storage actually holds, even if the write failed
  await refreshSession();
}

async function refreshSession(): Promise<void> {
  const { focusActive } = await getSettings();
  elements.sessionToggle.checked = focusActive;
  elements.sessionStatus.textContent = `Focus session: ${focusActive ? "On" : "Off"}`;
}

// ---------- blocked site list ----------

elements.addSiteForm.addEventListener("submit", (event) => {
  event.preventDefault(); // handle it here instead of reloading the popup
  void addSite(elements.siteInput.value);
});

elements.siteInput.addEventListener("input", clearError);

void refreshSites();

async function addSite(raw: string): Promise<void> {
  let result: AddSiteResult;
  try {
    result = await addBlockedSite(raw);
  } catch (error) {
    console.error(LOG_PREFIX, "couldn't save the site:", error);
    return;
  }
  if (!result.ok) {
    showError(ERROR_MESSAGES[result.error]);
    elements.siteInput.focus();
    return;
  }
  elements.siteInput.value = "";
  clearError();
  await refreshSites();
}

async function removeSite(site: string, index: number): Promise<void> {
  try {
    await removeBlockedSite(site);
  } catch (error) {
    console.error(LOG_PREFIX, "couldn't remove the site:", error);
    return;
  }
  await refreshSites();

  // the clicked button is gone. move focus to the item that took its place or the one
  // before it, or to the input if the list is now empty
  const buttons = elements.siteList.querySelectorAll("button");
  const next = buttons[Math.min(index, buttons.length - 1)];
  (next ?? elements.siteInput).focus();
}

async function refreshSites(): Promise<void> {
  const { blockedSites } = await getSettings();
  renderSites(blockedSites);
}

function renderSites(sites: readonly string[]): void {
  elements.siteList.hidden = sites.length === 0;
  elements.emptyState.hidden = sites.length > 0;

  // rebuilding replaces every button and drops keyboard focus, so skip it when the list
  // on screen already matches
  const shown = Array.from(elements.siteList.children, (item) => item.getAttribute("data-site"));
  if (shown.length === sites.length && shown.every((site, i) => site === sites[i])) return;

  elements.siteList.replaceChildren(...sites.map(createSiteItem));
}

/** builds one list item with dom methods. site is only ever set as text */
function createSiteItem(site: string, index: number): HTMLLIElement {
  const domain = document.createElement("span");
  domain.className = "site-list__domain";
  domain.textContent = site;

  // the button shows "Remove" and screen readers hear "Remove <site>"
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
