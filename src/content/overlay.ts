// Content script that draws the "Stay focused" warning overlay on a page.
// Not listed in manifest.json: the service worker injects it into a tab's top frame
// with chrome.scripting.executeScript when the tab is on a blocked site.
//
// Chrome runs injected files as classic scripts, not ES modules. Keep this file free
// of top-level `import`/`export`: tsc emits `export {};` for any module file (even one
// with only `import type`), and that line fails to parse in a classic script.
//
// Everything is wrapped in a function so nothing leaks into the global scope that
// TypeScript checks against.

(() => {
  // Copies of OverlayCommand and OverlayEvent in src/shared/types.ts. This file can't
  // import them, so keep the two in sync.
  type OverlayCommand = { type: "SHOW_WARNING"; hostname: string } | { type: "HIDE_WARNING" };
  type OverlayEvent = { type: "BACK_TO_WORK" } | { type: "DISMISSED"; hostname: string };

  const LOG_PREFIX = "[Tab Switcher Blacklist]";
  // A custom tag name, so page rules for div, span, etc. don't match the host element.
  const HOST_TAG = "tab-switcher-blacklist-overlay";

  // A new injection replaces any earlier copy of this script instead of deferring to
  // it. After the extension is reloaded or updated, a copy injected before that can
  // still be in the page, but its chrome.runtime connection is dead, so it would never
  // receive SHOW_WARNING again.
  const scope = window as typeof window & { __focusOverlayCleanup?: () => void };
  try {
    scope.__focusOverlayCleanup?.();
  } catch (error) {
    console.warn(LOG_PREFIX, "couldn't fully clean up the previous overlay script:", error);
  }
  // If an old copy ran somewhere this copy can't see its globals, its overlay is still
  // in the page's (shared) DOM. Remove it so there's never more than one.
  document.querySelectorAll(HOST_TAG).forEach((stale) => stale.remove());

  // Colors and font copied from src/popup/popup.css (a shadow root can't read it).
  // Units are px because pages such as YouTube change the root font size.
  const STYLES = `
    :host {
      all: initial !important;
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
      display: block !important;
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

  // What the next injection calls to retire this copy. Hide first: removing the
  // listener can throw if this copy's extension context is already gone.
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

    // Fullscreen elements sit in the browser's top layer, above any z-index, so a
    // fullscreen video would cover the overlay. Leaving fullscreen needs no user click.
    if (document.fullscreenElement) {
      document.exitFullscreen().catch((error: unknown) => {
        console.warn(LOG_PREFIX, "couldn't exit fullscreen:", error);
      });
    }

    // Quiet the page behind the warning, including media that starts while it's up
    // (autoplay, the next video). Nothing is resumed afterwards: that's the user's call.
    pauseMedia(document);
    document.addEventListener("play", pauseOnPlay, true);

    const host = document.createElement(HOST_TAG);
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = STYLES;

    const heading = createElement("h2", "heading", "Stay focused");
    heading.id = "heading";

    const message = createElement("p", "message");
    message.id = "message";
    message.append(
      createElement("strong", "site", hostname), // textContent, never HTML
      " is on your blocked list during this focus session.",
    );

    const backButton = createElement("button", "button button--primary", "Back to work");
    const dismissButton = createElement("button", "button button--secondary", "Dismiss");
    backButton.type = dismissButton.type = "button";

    // Hide right away, then tell the service worker. If the message fails (for example,
    // the extension was reloaded since this copy was injected), the page still isn't
    // left covered by a warning nothing can close.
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

    // aria-modal promises the page behind is out of reach, so keep Tab inside the card.
    // With exactly two buttons, Tab and Shift+Tab both move to the other one.
    card.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      event.preventDefault();
      (shadow.activeElement === backButton ? dismissButton : backButton).focus();
    });

    const backdrop = createElement("div", "backdrop");
    backdrop.append(card);
    shadow.append(style, backdrop);

    // Stop page keyboard shortcuts (such as YouTube's Space for play/pause) from seeing
    // keys pressed in the overlay. The buttons' own Enter/Space activation still works.
    // Escape deliberately does nothing: leaving the warning should take a click.
    for (const type of ["keydown", "keyup", "keypress"] as const) {
      host.addEventListener(type, (event) => event.stopPropagation());
    }

    document.documentElement.append(host);
    overlayHost = host;
    backButton.focus();
  }

  function hideWarning(): void {
    overlayHost?.remove();
    overlayHost = null;
    document.removeEventListener("play", pauseOnPlay, true);
  }

  /** Pauses playing <video> and <audio> in `root`, including inside open shadow roots. */
  function pauseMedia(root: Document | ShadowRoot): void {
    root.querySelectorAll<HTMLMediaElement>("video, audio").forEach((media) => {
      if (!media.paused) media.pause();
    });
    // Some sites wrap their players in web components.
    root.querySelectorAll("*").forEach((element) => {
      if (element.shadowRoot) pauseMedia(element.shadowRoot);
    });
  }

  // "play" doesn't bubble, so this listens in the capture phase.
  function pauseOnPlay(event: Event): void {
    // A newer copy of this script may have swept this copy's overlay away (see the top
    // of the file) without being able to remove this listener. Stop pausing then.
    if (!overlayHost?.isConnected) {
      document.removeEventListener("play", pauseOnPlay, true);
      return;
    }
    if (event.target instanceof HTMLMediaElement) event.target.pause();
  }

  async function notifyServiceWorker(event: OverlayEvent): Promise<void> {
    try {
      await chrome.runtime.sendMessage(event);
    } catch (error) {
      // Throws "Extension context invalidated" if the extension was reloaded since
      // this copy was injected. The overlay is already hidden, so just log it.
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
