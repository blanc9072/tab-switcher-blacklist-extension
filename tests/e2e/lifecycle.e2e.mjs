// end-to-end tests that the extension keeps working when chrome stops its service
// worker and after the extension reloads with a blocked tab already open
// run with `npm run test:e2e`. each test gets its own browser with a new temporary profile

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import {
  clickWarningButton,
  launchExtension,
  OVERLAY,
  overlayCount,
  startTestSites,
  TEST_TIMEOUT_MS,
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

describe("service worker termination", () => {
  it("still warns, and still knows the safe tab, after the worker is stopped", options, async () => {
    extension = await launchExtension();
    const blocked = await extension.openTab(sites.url("blocked.test"));
    const safe = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(safe);

    await extension.stopWorker();

    // chrome starts a new worker to deliver tabs.onActivated
    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
    await extension.attachWorker();

    // "Back to work" needs the safe tab the old worker saved to storage
    await clickWarningButton(blocked.page, "Back to work");
    await extension.waitForActiveTab(safe.tabId);
  });
});

describe("extension reload", () => {
  it("replaces a warning left from before the reload with one working warning", options, async () => {
    extension = await launchExtension({ developerMode: true });
    const blocked = await extension.openTab(sites.url("blocked.test"));
    const safe = await extension.openTab(sites.url("safe.test"));
    await extension.startSessionOn(safe);

    // leave a warning up in the blocked tab and then move to the safe tab
    await blocked.page.bringToFront();
    await extension.waitForWarning(blocked.page, "blocked.test");
    const oldWarning = await blocked.page.$(OVERLAY);
    await extension.switchTo(safe);

    await extension.reloadExtension();
    await extension.waitForBadge("ON"); // restored by onInstalled with reason "update"
    assert.equal(
      (await extension.getLocal()).focusActive,
      true,
      "the session should survive a reload",
    );
    assert.deepEqual(await extension.getSession(), {}, "a reload should clear session storage");
    assert.equal(
      await overlayCount(blocked.page),
      1,
      "the old warning should still be on the page",
    );

    // switch to the tab without reloading the page
    const mark = extension.logMark();
    await blocked.page.bringToFront();
    await extension.waitForLog(`tab ${blocked.tabId}: warning shown for blocked.test`, mark);
    assert.equal(
      await overlayCount(blocked.page),
      1,
      "expected exactly one warning after the reload",
    );
    assert.equal(
      await oldWarning.evaluate((host) => host.isConnected),
      false,
      "the old warning should have been replaced",
    );

    // the new warning reaches the new worker
    await clickWarningButton(blocked.page, "Dismiss");
    await extension.waitForNoWarning(blocked.page);
    await extension.waitForDismissal(blocked.tabId, "blocked.test");
  });
});
