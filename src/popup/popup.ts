// Popup script, loaded by popup.html as an ES module (after the HTML has parsed).

import {
  addBlockedSite,
  getSettings,
  removeBlockedSite,
  setFocusActive,
  type AddSiteError,
} from "../shared/storage.js";
import type { Settings } from "../shared/types.js";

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

/** How often the elapsed time in the session status is redrawn. */
const STATUS_REFRESH_MS = 30_000;

// Stay in sync with changes made elsewhere: another open popup, the service worker
// console, or this popup's own writes. Storage is the single source of truth.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if ("focusActive" in changes || "focusStartedAt" in changes) void refreshSession();
  if ("blockedSites" in changes) void refreshList();
});

// ---------- Focus session ----------

/** The session as last read from storage, kept so the timer can redraw the status. */
let session: Pick<Settings, "focusActive" | "focusStartedAt"> = {
  focusActive: false,
  focusStartedAt: null,
};

elements.sessionToggle.addEventListener("change", () => {
  void toggleSession(elements.sessionToggle.checked);
});

setInterval(renderSession, STATUS_REFRESH_MS);
void refreshSession();

async function toggleSession(active: boolean): Promise<void> {
  try {
    await setFocusActive(active);
  } catch (error) {
    console.error("[Tab Switcher Blacklist] couldn't save the focus session:", error);
  }
  // Show what storage actually holds, including if the write failed.
  await refreshSession();
}

async function refreshSession(): Promise<void> {
  const { focusActive, focusStartedAt } = await getSettings();
  session = { focusActive, focusStartedAt };
  renderSession();
}

function renderSession(): void {
  elements.sessionToggle.checked = session.focusActive;
  elements.sessionStatus.textContent = `Focus session: ${describeSession(session)}`;
}

/** "Off", "On · <1 min", "On · 12 min", or just "On" if the start time is unknown. */
function describeSession({ focusActive, focusStartedAt }: typeof session): string {
  if (!focusActive) return "Off";
  if (focusStartedAt === null) return "On";
  const minutes = Math.floor((Date.now() - focusStartedAt) / 60_000);
  return `On · ${minutes < 1 ? "<1" : minutes} min`;
}

// ---------- Blocked site list ----------

elements.addSiteForm.addEventListener("submit", (event) => {
  event.preventDefault(); // handle it here instead of reloading the popup
  void addSite(elements.siteInput.value);
});

elements.siteInput.addEventListener("input", clearError);

void refreshList();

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
