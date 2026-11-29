# tab-switcher-blacklist-extension

When you're working at your computer, it's really easy to just mindlessly switch tabs on chrome to a site like youtube, instagram, or reddit, which kills your productivity. I am building a lightweight Chrome extension that detects when you switch to a distracting site during focus sessions and provides a popup warning to redirect your attention.

## What it does

- You turn on a focus session from the toolbar popup. The icon shows ON while it runs, and it stays on after a browser restart until you turn it off.
- During a session, going to a blocked site covers the page with a "Stay focused" warning. Switching tabs, switching windows, typing an address and following a link all count.
- The blocked list starts with youtube.com, instagram.com and reddit.com. You can add and remove sites. A site also covers its subdomains, so youtube.com blocks m.youtube.com too.
- Back to work takes you to the last tab that wasn't on a blocked site. If there isn't one, or it's the same tab, it just hides the warning.
- Dismiss hides the warning. It stays hidden in that tab until the tab goes to a different site.
- Escape does nothing. Leaving the warning takes a click.
- Nothing leaves your computer. No accounts, no tracking, no network requests.

## Install

You need Node.js 18 or newer and Google Chrome.

```sh
npm install
npm run build
```

Then open chrome://extensions, turn on Developer mode, click Load unpacked and pick the dist folder.

After you change the code, run `npm run build` again and click reload on the extension's card.

## Use

Click the extension's icon and turn on the switch to start a session. Turn it off to end it. Ending a session hides every warning on screen.

To block a site, type it and press Enter. You can paste a full address like https://www.reddit.com/r/all and it keeps just reddit.com. Click Remove to unblock a site.

List changes apply the next time you switch tabs or load a page.

## Permissions

- storage: saves your blocked list and whether a session is on
- tabs: reads the address of the tab you switch to
- scripting: adds the warning to a page only when it's needed
- all sites: Chrome only lets an extension draw on pages it has access to, and your list can hold any site. The extension only reads the current tab's address and never sends anything anywhere.

## Known limits

- A fullscreen video, or the page's own popups, can cover the warning.
- The warning doesn't pause video or audio.
- Removing a site doesn't hide a warning that's already up. Ending the session does.
- The popup doesn't show how long a session has run.
- Tab can move from the warning into the page, and the page's keyboard shortcuts still work.
- Dismissals and the Back to work tab reset when Chrome restarts or the extension reloads. The session itself stays on.
- A warning left from before a reload stays until you click it, or until you switch to that tab during a session.
- Chrome doesn't allow extensions on chrome:// pages, the new tab page or the Chrome Web Store.
- Blocking is by site, not by page. You can block youtube.com but not just youtube.com/shorts.

## Development

- `npm run build` compiles src into dist and copies the html, css, manifest and icons
- `npm run watch` recompiles the TypeScript on save. Run a full build after changing html, css or the manifest.
- `npm run clean` deletes dist
- `npm test` runs the unit tests

The service worker logs every check. Open its console from "Inspect views: service worker" on the extension's card.

## Tests

`npm test` runs the unit tests for the helpers in src/shared.

Everything else is checked by hand in Chrome:

- Start a session and switch to a blocked site. The warning should show.
- Try Back to work and Dismiss.
- Turn the session off. Every warning should go away.
- Start a session, quit Chrome fully and reopen it. The icon should still show ON.
- Switch to a blocked site from another window. It should warn.
