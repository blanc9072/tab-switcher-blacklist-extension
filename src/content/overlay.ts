// content script that draws the "Stay focused" warning over a blocked page
// it isn't listed in manifest.json. service-worker.ts injects it into a tab's top frame
// with chrome.scripting.executeScript and then sends it SHOW_WARNING or HIDE_WARNING
// clicks on its buttons go back to the worker as BACK_TO_WORK or DISMISSED
//
// chrome runs injected files as classic scripts, not es modules, so this file has no
// import or export. tsc adds `export {};` to any module file, even one with only
// `import type`, and that line is a syntax error in a classic script
//
// everything is wrapped in a function so nothing leaks into the global scope tsc checks

(() => {
  // copies of OverlayCommand and OverlayEvent from src/shared/types.ts since this file
  // can't import them. keep the two in sync
  type OverlayCommand = { type: "SHOW_WARNING"; hostname: string } | { type: "HIDE_WARNING" };
  type OverlayEvent = { type: "BACK_TO_WORK" } | { type: "DISMISSED"; hostname: string };

  const LOG_PREFIX = "[Tab Switcher Blacklist]";
  // a custom tag name so page rules for div, span and so on never match the host element
  // tests/e2e finds the overlay by this tag
  const HOST_TAG = "tab-switcher-blacklist-overlay";

  // a new injection replaces any earlier copy of this script instead of deferring to it
  // after the extension reloads or updates an older copy can still be in the page, but
  // its chrome.runtime connection is dead so it would never get SHOW_WARNING again
  const scope = window as typeof window & { __focusOverlayCleanup?: () => void };
  try {
    scope.__focusOverlayCleanup?.();
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't fully clean up the previous overlay script:", error);
  }
  // if an old copy ran where this copy can't see its globals, its overlay is still in
  // the page's shared dom. remove it so there's never more than one
  document.querySelectorAll(HOST_TAG).forEach((stale) => stale.remove());

  // the warning lives in a shadow root so page css can't reach it and its css can't
  // leak out. colors and font are copied from src/popup/popup.css since a shadow root
  // can't load that file
  // units are px because youtube sets the root font size to 10px, which rem follows
  // page rules that match the host beat :host rules unless those are !important. reddit
  // hides every undefined custom element with :not(:defined) { visibility: hidden }, and
  // all: initial !important undoes that. it also forces the rules after it to be !important
  const STYLES = `
    :host {
      all: initial !important;
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .backdrop {
      --color-bg: #f4f5f7;
      --color-surface: #ffffff;
      --color-border: #e1e4e8;
      --color-control-border: #7b8592;
      --color-text: #1c2026;
      --color-text-muted: #5a6370;
      --color-accent: #2251cc;
      --color-accent-hover: #1b43ab;
      --color-on-accent: #ffffff;
      --color-focus: #2251cc;
      --color-scrim: rgba(18, 20, 24, 0.55);

      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: var(--color-scrim);
      backdrop-filter: blur(6px);
      color: var(--color-text);
      color-scheme: light dark;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.4;
    }

    @media (prefers-color-scheme: dark) {
      .backdrop {
        --color-bg: #121418;
        --color-surface: #1c1f25;
        --color-border: #2c313a;
        --color-control-border: #6f7885;
        --color-text: #e7e9ec;
        --color-text-muted: #a2aab5;
        --color-accent: #86a8ff;
        --color-accent-hover: #a3bdff;
        --color-on-accent: #0c1424;
        --color-focus: #86a8ff;
        --color-scrim: rgba(0, 0, 0, 0.65);
      }
    }

    .card {
      width: 100%;
      max-width: 360px;
      padding: 24px;
      background: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: 12px;
      box-shadow: 0 16px 48px rgba(0, 0, 0, 0.3);
    }

    .heading {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
    }

    .message {
      margin: 0 0 20px;
      color: var(--color-text-muted);
    }

    .site {
      color: var(--color-text);
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .actions {
      display: flex;
      gap: 8px;
    }

    .button {
      flex: 1;
      margin: 0;
      padding: 10px 12px;
      border: 1px solid transparent;
      border-radius: 6px;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }

    .button:focus {
      outline: 2px solid var(--color-focus);
      outline-offset: 2px;
    }

    .button--primary {
      background: var(--color-accent);
      color: var(--color-on-accent);
    }

    .button--primary:hover {
      background: var(--color-accent-hover);
    }

    .button--secondary {
      background: transparent;
      border-color: var(--color-control-border);
      color: var(--color-text);
    }

    .button--secondary:hover {
      background: var(--color-bg);
    }
  `;

  let overlayHost: HTMLElement | null = null;

  chrome.runtime.onMessage.addListener(onMessage);

  // what the next injection calls to retire this copy
  // hide first since removing the listener can throw once this copy's context is gone
  scope.__focusOverlayCleanup = () => {
    hideWarning();
    chrome.runtime.onMessage.removeListener(onMessage);
  };

  function onMessage(
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): void {
    if (!isOverlayCommand(message)) return;
    if (message.type === "SHOW_WARNING") showWarning(message.hostname);
    else hideWarning();
    sendResponse({ ok: true });
  }

  function isOverlayCommand(value: unknown): value is OverlayCommand {
    if (typeof value !== "object" || value === null) return false;
    const { type, hostname } = value as { type?: unknown; hostname?: unknown };
    return type === "HIDE_WARNING" || (type === "SHOW_WARNING" && typeof hostname === "string");
  }

  function showWarning(hostname: string): void {
    if (overlayHost?.isConnected) return;

    const host = document.createElement(HOST_TAG);
    // tests/e2e reaches the buttons through this open root
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = STYLES;

    const heading = createElement("h2", "heading", "Stay focused");
    heading.id = "heading";

    const message = createElement("p", "message");
    message.id = "message";
    message.append(
      createElement("strong", "site", hostname), // textContent, never html
      " is on your blocked list during this focus session.",
    );

    const backButton = createElement("button", "button button--primary", "Back to work");
    const dismissButton = createElement("button", "button button--secondary", "Dismiss");
    backButton.type = dismissButton.type = "button";

    // hide right away and then tell the service worker. if the message fails, say
    // because the extension reloaded since this copy was injected, the page still isn't
    // left under a warning nothing can close
    backButton.addEventListener("click", () => {
      hideWarning();
      void notifyServiceWorker({ type: "BACK_TO_WORK" });
    });
    dismissButton.addEventListener("click", () => {
      hideWarning();
      void notifyServiceWorker({ type: "DISMISSED", hostname });
    });

    const actions = createElement("div", "actions");
    actions.append(backButton, dismissButton);

    const card = createElement("div", "card");
    card.setAttribute("role", "alertdialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", heading.id);
    card.setAttribute("aria-describedby", message.id);
    card.append(heading, message, actions);

    const backdrop = createElement("div", "backdrop");
    backdrop.append(card);
    shadow.append(style, backdrop);

    document.documentElement.append(host);
    overlayHost = host;
    // escape has no handler on purpose since leaving the warning should take a click
    backButton.focus();
  }

  function hideWarning(): void {
    overlayHost?.remove();
    overlayHost = null;
  }

  async function notifyServiceWorker(event: OverlayEvent): Promise<void> {
    try {
      await chrome.runtime.sendMessage(event);
    } catch (error) {
      // throws "Extension context invalidated" if the extension reloaded since this copy
      // was injected. the overlay is already hidden so just log it
      console.warn(LOG_PREFIX, `couldn't send ${event.type} to the extension:`, error);
    }
  }

  function createElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
})();
