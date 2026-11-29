// Popup script, loaded by popup.html as an ES module (after the HTML has parsed).
// Milestone 3 only looks up the elements; nothing is wired up yet.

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

// TODO(milestone 4): load, add and remove blocked sites through chrome.storage, using
// elements.addSiteForm, siteInput, siteError, siteList and emptyState.
// TODO(milestone 7): wire elements.sessionToggle and sessionStatus to the focus session.

export {};
