// end-to-end tests for when the warning shows during a focus session, its buttons,
// ending the session and editing the list mid session
// run with `npm run test:e2e`. each test gets its own browser with a new temporary profile

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import {
  assertHttp,
  clickWarningButton,
  launchExtension,
  navigate,
  OVERLAY,
  overlayCount,
  removeSite,
  startTestSites,
  submitSite,
  TEST_BLOCKED_SITES,
  TEST_TIMEOUT_MS,
  waitInPage,
} from "./harness.mjs";

const options = { timeout: TEST_TIMEOUT_MS };

/** @type {Awaited<ReturnType<typeof startTestSites>>} */
let sites;
/** @type {Awaited<ReturnType<typeof launchExtension>> | undefined} */
let extension;

before(async () => {
  sites = await startTestSites();
});
after(() => sites?.close());
afterEach(async () => {
  await extension?.close();
  extension = undefined;
});

describe("switching tabs", () => {
  it("warns on blocked sites and their subdomains, only during a session", options, async () => {
    extension = await launchExtension();
    const blocked = await extension.openTab(sites.url("blocked.test"));
    const sub = await extension.openTab(sites.url("sub.blocked.test"));
    const safe = await extension.openTab(sites.url("safe.test"));

    for (const tab of [blocked, sub]) {
      await extension.switchTo(tab);
      await extension.expectNoWarning(tab.page, "no focus session is running");
    }

    await extension.switchTo(safe);
    await extension.startSessionOn(safe);

    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
    const firstWarning = await blocked.page.$(OVERLAY);

    await extension.switchTo(safe);
    await extension.expectNoWarning(safe.page, "safe.test isn't blocked");

    // switching back keeps the warning that's already up instead of adding another
    const mark = extension.logMark();
    await blocked.page.bringToFront();
    await extension.waitForLog(`tab ${blocked.tabId}: warning shown for blocked.test`, mark);
    assert.equal(
      await overlayCount(blocked.page),
      1,
      "switching back must not add a second warning",
    );
    assert.ok(
      await firstWarning.evaluate((host) => host.isConnected),
      "the original warning should still be the one showing",
    );

    await sub.page.bringToFront();
    await extension.waitForWarning(sub.page, "sub.blocked.test");
  });
});

describe("navigation", () => {
  it("warns after a tab loads a blocked site", options, async () => {
    extension = await launchExtension();
    const tab = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(tab);

    // loaded like a typed address
    await navigate(tab.page, sites.url("blocked.test", "/typed"));
    await extension.waitForWarning(tab.page, "blocked.test");

    // reached by following a link on a safe page
    const target = sites.url("other-blocked.test", "/linked");
    await navigate(tab.page, sites.url("safe.test", `/?link=${encodeURIComponent(target)}`));
    await Promise.all([tab.page.waitForNavigation(), tab.page.click("#link")]);
    assertHttp(tab.page, target);
    await extension.waitForWarning(tab.page, "other-blocked.test");
  });
});

describe('"Back to work"', () => {
  it("switches to the last safe tab, and switching back warns again", options, async () => {
    extension = await launchExtension();
    const blocked = await extension.openTab(sites.url("blocked.test"));
    const safe = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(safe);

    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
    assert.equal(
      await blocked.page.$eval(OVERLAY, (host) => host.shadowRoot.activeElement?.textContent),
      "Back to work",
      'keyboard focus should start on "Back to work"',
    );

    await clickWarningButton(blocked.page, "Back to work");
    await extension.waitForActiveTab(safe.tabId);
    await extension.waitForNoWarning(blocked.page);
    const tabs = await extension.evaluate(() => chrome.tabs.query({}));
    assert.equal(tabs.length, 3, "no tab should close");

    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
  });

  it("just hides the warning when the blocked site is in the safe tab itself", options, async () => {
    extension = await launchExtension();
    const tab = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(tab);

    const blockedUrl = sites.url("blocked.test");
    await navigate(tab.page, blockedUrl);
    await extension.waitForWarning(tab.page, "blocked.test");
    const mark = extension.logMark();
    await clickWarningButton(tab.page, "Back to work");
    await extension.waitForLog(`tab ${tab.tabId}: back to work, no other safe tab`, mark);
    await extension.waitForNoWarning(tab.page);
    assert.equal(tab.page.url(), blockedUrl, "the tab should stay on the blocked page");
  });
});

describe('"Dismiss"', () => {
  it("lasts while the tab stays on that site", options, async () => {
    extension = await launchExtension();
    const blocked = await extension.openTab(sites.url("blocked.test", "/one"));
    const safe = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(safe);

    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
    await clickWarningButton(blocked.page, "Dismiss");
    await extension.waitForNoWarning(blocked.page);
    await extension.waitForDismissal(blocked.tabId, "blocked.test");

    const skipped = `tab ${blocked.tabId}: blocked.test was dismissed, not warning`;

    // another page on the same site
    let mark = extension.logMark();
    await navigate(blocked.page, sites.url("blocked.test", "/two"));
    await extension.waitForLog(skipped, mark);
    assert.equal(await overlayCount(blocked.page), 0, "a page on the dismissed site must not warn");

    // switching away and back
    mark = extension.logMark();
    await safe.page.bringToFront();
    await blocked.page.bringToFront();
    await extension.waitForLog(skipped, mark);
    assert.equal(await overlayCount(blocked.page), 0, "switching back must not warn after Dismiss");

    // going to a different site ends the dismissal so coming back warns again
    await navigate(blocked.page, sites.url("other-blocked.test"));
    await extension.waitForWarning(blocked.page, "other-blocked.test");
    await navigate(blocked.page, sites.url("blocked.test", "/three"));
    await extension.waitForWarning(blocked.page, "blocked.test");
  });
});

describe("ending the session", () => {
  it("hides every warning and clears the badge when switched off in the popup", options, async () => {
    extension = await launchExtension();
    const popup = await extension.openPopup();
    const blocked = await extension.openTab(sites.url("blocked.test"));
    const other = await extension.openTab(sites.url("other-blocked.test"));

    await popup.page.bringToFront();
    await popup.page.click("#session-toggle");
    await extension.waitForBadge("ON");
    for (const [tab, host] of [[blocked, "blocked.test"], [other, "other-blocked.test"]]) {
      await tab.page.bringToFront();
      await extension.waitForWarning(tab.page, host);
    }

    await popup.page.bringToFront();
    await popup.page.click("#session-toggle");
    await waitInPage(
      popup.page,
      () => document.querySelector("#session-status").textContent === "Focus session: Off",
      'the status never read "Focus session: Off"',
    );
    await extension.waitForBadge("");
    await extension.waitForNoWarning(blocked.page);
    await extension.waitForNoWarning(other.page);

    assert.equal((await extension.getLocal()).focusActive, false);
    await extension.waitInWorker(
      async () => (await chrome.storage.session.get("warningTabIds")).warningTabIds?.length === 0,
      "the list of tabs showing a warning was never cleared",
    );

    await extension.switchTo(blocked);
    await extension.expectNoWarning(blocked.page, "the focus session is over");
  });
});

describe("editing the list during a session", () => {
  it("uses the new list from the next switch, and ending the session still hides the warning", options, async () => {
    extension = await launchExtension();
    // the real popup sits over the page, so here the popup page stays a background tab
    // and the page the user is on stays the active tab
    const popup = await extension.openPopup();
    const other = await extension.openTab(sites.url("work.test"));
    const tab = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(tab);
    const waitForList = (expected, description) =>
      extension.waitInWorker(
        async (list) =>
          JSON.stringify((await chrome.storage.local.get("blockedSites")).blockedSites) ===
          JSON.stringify(list),
        description,
        expected,
      );

    // adding the current site warns the next time the tab is switched to
    await submitSite(popup.page, "safe.test");
    await waitForList([...TEST_BLOCKED_SITES, "safe.test"], "safe.test was never saved");
    await extension.switchTo(other);
    await tab.page.bringToFront();
    await extension.waitForWarning(tab.page, "safe.test");

    // removing it leaves that warning up. after the next check marks the tab safe, the
    // tab must still be on the warning list so ending the session hides the warning
    await removeSite(popup.page, "safe.test");
    await waitForList(TEST_BLOCKED_SITES, "safe.test was never removed from storage");
    await other.page.bringToFront();
    await extension.waitForSafeTab(other.tabId);
    await tab.page.bringToFront();
    await extension.waitForSafeTab(tab.tabId);
    assert.equal(
      await overlayCount(tab.page),
      1,
      "the warning from before the removal should still be up",
    );

    await extension.setLocal({ focusActive: false });
    await extension.waitForNoWarning(tab.page);
  });
});
