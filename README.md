# tab-switcher-blacklist-extension

When you're working at your computer, it's really easy to just mindlessly switch tabs on chrome to a site like youtube, instagram, or reddit, which kills your productivity. I am building a lightweight Chrome extension that detects when you switch to a distracting site during focus sessions and provides a popup warning to redirect your attention.

## Features

- **Focus sessions.** Start and stop a session from the toolbar popup. While one is running, the toolbar icon shows an **ON** badge. A session keeps running across browser restarts until you turn it off.
- **Your own blocked list.** It starts with youtube.com, instagram.com and reddit.com. Add or remove sites at any time. Each entry also covers its subdomains, so `youtube.com` blocks `m.youtube.com` too.
- **A warning on the page.** During a session, switching to a blocked site covers the page with a "Stay focused" warning. That includes changing tabs, changing windows, typing the address, or following a link.
- **Accessible.** The warning works with the keyboard and screen readers, and follows your system's light or dark mode.
- **Private.** No accounts, no tracking, and no network requests. Everything stays in Chrome's storage on your computer.

## Installation

You need [Node.js](https://nodejs.org/) 22.12 or newer (includes npm) and Google Chrome. `npm install` also downloads a test browser of about 390 MB (see [Testing](#testing)). To skip that download, run `PUPPETEER_SKIP_DOWNLOAD=1 npm install`.

1. Build the extension:

   ```sh
   npm install
   npm run build
   ```

2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/` folder.
4. Optional: pin the extension from Chrome's Extensions menu (the puzzle-piece icon), so its icon and badge stay visible.

After pulling new changes, run `npm run build` again and click the reload icon on the extension's card.

## Usage

### Start and stop a focus session

Click the extension's toolbar icon and turn on **Warn me when I switch to a blocked site**. The status changes to "Focus session: On" and the toolbar icon shows **ON**. If the tab you're on is already a blocked site, the warning appears right away.

Turn the switch off to end the session. Any warnings on screen disappear, and the badge clears.

### Manage your blocked sites

Type a site under **Blocked sites** and press **Add** (or Enter). You can paste a full address like `https://www.reddit.com/r/all`: the extension keeps only the site (`reddit.com`). Click **Remove** next to a site to unblock it.

Changes take effect the next time you switch tabs or load a page. If you add the site you're on during a session, the warning appears the next time you switch to that tab or load a page in it.

### When the warning appears

- **Back to work** takes you to the last tab you used that isn't on a blocked site, and brings its window to the front. If you opened the blocked site in that same tab (for example, by typing it into the address bar), or there is no such tab, it just hides the warning. The blocked tab is never closed. Switching back to it warns you again.
- **Dismiss** hides the warning and lets you stay. It won't come back in that tab while you stay on that site. If the tab goes to a different site and later comes back, you're warned again.
- **Escape** doesn't close the warning, on purpose: leaving it should take a deliberate click.

## Permissions explained

| Permission | Why it's needed |
| --- | --- |
| `storage` | Saves your blocked list and whether a focus session is on. Also keeps short-lived notes for the current browser session, such as which tab to return to and where you dismissed the warning. Chrome clears those when it closes or the extension reloads. |
| `tabs` | Lets the extension read the address of the tab you switch to, so it can compare it with your list. With `<all_urls>` (below) also granted, this may be unnecessary for websites. It stays until that has been confirmed in Chrome. |
| `scripting` | Adds the warning to a blocked page only when it's needed, instead of running a script on every page you visit. |
| `<all_urls>` (site access) | Chrome only lets an extension add something to pages it has access to. Your list can contain any site, so the extension asks for access to all of them. Chrome describes this as "Read and change all your data on all websites". In practice, the extension only reads the address of the tab you're on, only draws the warning on sites from your list, and never sends anything anywhere. |

The toolbar badge and switching tabs or windows need no extra permissions.

## Known limits

- **Fullscreen.** A fullscreen video can cover the warning. So can other content the page shows on top of everything, such as its own modal dialogs or popovers.
- **Video and audio keep playing.** The warning doesn't pause media on the page.
- **List changes wait for the next switch.** Adding the site you're on warns the next time you switch to that tab or load a page in it. Removing a site leaves a warning that's already showing. Its buttons still work, and ending the session hides it.
- **No timer.** The popup shows whether a focus session is on, not how long it has run.
- **Keyboard.** Tab can move from the warning's buttons into the page behind it, and the page's own keyboard shortcuts still work while the warning is up.
- **Dismissals reset when the extension reloads or updates**, and when Chrome restarts. So does the tab that **Back to work** returns to. The focus session itself stays on.
- **Warnings left over from before a reload or update** stay on screen until you click one of their buttons. During a session, switching to that tab also replaces the old warning with a working one. Turning the session off can't reach them.
- **Some pages can't be blocked.** Chrome doesn't let extensions run on `chrome://` pages, the New Tab page, or the Chrome Web Store. Only `http` and `https` sites are checked.
- **Blocking is by site, not by page.** You can block `youtube.com`, but not just `youtube.com/shorts`.

## Development

- `npm run build`: deletes `dist/`, compiles `src/**/*.ts` with `tsc`, then runs `scripts/copy-static.mjs` to copy the HTML, CSS, `manifest.json` and icons into `dist/`.
- `npm run watch`: recompiles TypeScript when a file changes. It doesn't copy static files, so run `npm run build` again after editing HTML, CSS, `manifest.json` or icons.
- `npm run clean`: deletes `dist/`.
- `npm test`: builds, then runs the unit tests. See [Testing](#testing).
- `npm run test:e2e`: builds, then runs the end-to-end tests in Chrome for Testing.

The service worker logs every check to its console, which you can open from **Inspect views: service worker** on the extension's card in `chrome://extensions`.

### Project layout

```
public/          copied as-is to the root of dist/ (manifest.json, icons/)
scripts/         build helpers
src/background/  service worker: watches tab switches, starts and ends focus sessions
src/content/     content script: the warning overlay
src/popup/       toolbar popup: focus session switch and blocked list
src/shared/      types and helpers shared by the service worker and popup
tests/           unit tests for the pure helpers in src/shared/
tests/e2e/       end-to-end tests that drive the built extension in a real browser
.puppeteerrc.cjs which browsers npm install downloads for the end-to-end tests
```

## Testing

There are two kinds of tests. Both use Node's built-in test runner, and both build first.

| Command | What it runs | Time |
| --- | --- | --- |
| `npm test` | Unit tests (`tests/*.test.mjs`) for the pure helpers in `src/shared/`, run in Node. No browser. | About a second |
| `npm run test:e2e` | End-to-end tests (`tests/e2e/*.e2e.mjs`) that install `dist/` in a real browser and check what you would check by hand. | About 15 seconds |

### End-to-end tests

The end-to-end tests use [Puppeteer](https://pptr.dev/) to drive Chrome for Testing in headless mode, with no window on screen. To watch them run, set `E2E_HEADFUL=1`:

```sh
E2E_HEADFUL=1 npm run test:e2e
```

They never visit real websites. A local web server answers for made-up hostnames such as `blocked.test` and `safe.test`, and each test starts with those sites as the blocked list. Every test gets a new browser with a new temporary profile, so no state carries over between tests.

They cover:
- a fresh install
- the popup's list and switch
- warnings when you switch tabs or navigate
- **Back to work** and **Dismiss**
- turning the session off
- editing the list during a session
- Chrome stopping the service worker
- reloading the extension with a blocked tab already open

The tests wait for the service worker's log lines (such as `tab-activated: tab 12 -> blocked.test`) to know when it has acted. If you change those messages in `service-worker.ts`, update the matching text in `tests/e2e/`.

**The test browser.** `npm install` downloads [Chrome for Testing](https://developer.chrome.com/blog/chrome-for-testing), a version of Chrome that matches the installed Puppeteer, into `~/.cache/puppeteer`, outside this repo. It takes about 390 MB on disk (measured on macOS). `.puppeteerrc.cjs` skips Puppeteer's second browser, chrome-headless-shell, because it can't run extensions. Useful commands:
- `npx puppeteer browsers list`: see what's installed.
- `npx puppeteer browsers clear`: delete the downloaded browsers.
- `npx puppeteer browsers install`: download again.

To keep the browser somewhere else, set `PUPPETEER_CACHE_DIR`.

### Checks to do by hand

The automated tests can't cover these, so check them before a release:
- **The badge survives quitting Chrome.** Start a focus session and quit Chrome completely (on macOS, Cmd+Q). Reopen it: the icon still shows **ON**, and the popup still shows the session as on.
- **The real toolbar popup.** The tests open `popup.html` in a tab. Click the toolbar icon once and check the popup looks and works the same.
- **Switching windows.** With a blocked site in one window, switch to it from another window: it warns.
