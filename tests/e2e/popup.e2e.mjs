// end-to-end tests for a fresh install, the popup's blocked list and starting a focus
// session from the popup. run with `npm run test:e2e`
// each test gets its own browser with a new temporary profile

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { DEFAULT_SETTINGS } from "../../dist/shared/types.js";
import {
  launchExtension,
  readPopup,
  removeSite,
  submitSite,
  TEST_BLOCKED_SITES,
  TEST_TIMEOUT_MS,
  waitInPage,
} from "./harness.mjs";

const options = { timeout: TEST_TIMEOUT_MS };
// messages from ERROR_MESSAGES in src/popup/popup.ts
const INVALID = "Enter a valid site, like youtube.com.";
const DUPLICATE = "That site is already on your list.";

/** @type {Awaited<ReturnType<typeof launchExtension>> | undefined} */
let extension;

afterEach(async () => {
  await extension?.close();
  extension = undefined;
});

describe("fresh install", () => {
  it("stores the defaults, with no focus session and an empty badge", options, async () => {
    extension = await launchExtension({ blockedSites: null });

    assert.deepEqual(
      await extension.getLocal(),
      DEFAULT_SETTINGS,
      "storage should hold exactly the default settings",
    );
    assert.equal(await extension.badgeText(), "", "the badge should be empty");

    const { page } = await extension.openPopup();
    const popup = await readPopup(page);
    assert.equal(popup.status, "Focus session: Off");
    assert.equal(popup.switchOn, false, "the focus session switch should be off");
    assert.deepEqual(
      popup.sites,
      DEFAULT_SETTINGS.blockedSites,
      "the popup should list the defaults",
    );
  });
});

describe("popup blocked list", () => {
  it("adds, rejects, safely renders and removes sites", options, async () => {
    extension = await launchExtension();
    const { page } = await extension.openPopup();
    assert.deepEqual((await readPopup(page)).sites, TEST_BLOCKED_SITES);

    const waitForError = (message) =>
      waitInPage(
        page,
        (expected) => document.querySelector("#site-error").textContent === expected,
        `the popup never showed the error "${message}"`,
        message,
      );
    const storedSites = async () => (await extension.getLocal()).blockedSites;

    // a pasted url is cut down to the site and added with enter, then the field clears
    await submitSite(page, "HTTPS://www.New-Site.test:8080/some/path?q=1#top");
    await waitInPage(
      page,
      () => document.querySelector('#site-list li[data-site="new-site.test"]') !== null,
      "new-site.test never appeared in the list",
    );
    const expected = [...TEST_BLOCKED_SITES, "new-site.test"];
    assert.deepEqual(await storedSites(), expected, "the normalized site should be saved");
    const afterAdd = await readPopup(page);
    assert.equal(afterAdd.input, "", "the field should clear after adding");
    assert.equal(afterAdd.error, null, "no error should show after adding");

    // rejected input shows an error and saves nothing. back to back cases use different
    // messages so waiting for each message proves that submission was handled
    await submitSite(page, "not a site");
    await waitForError(INVALID);
    await submitSite(page, "www.Blocked.test/anything");
    await waitForError(DUPLICATE);
    await submitSite(page, "<b>x</b>.com");
    await waitForError(INVALID);
    assert.deepEqual(await storedSites(), expected, "rejected input must not be saved");
    assert.equal(await page.$("b"), null, "typed markup must never become a <b> element");

    // even if markup gets into storage some other way the list shows it as text
    await extension.setLocal({ blockedSites: [...expected, "<b>x</b>.com"] });
    await waitInPage(
      page,
      () => document.querySelectorAll("#site-list li").length === 4,
      "the popup never showed the stored entry",
    );
    assert.equal(await page.$("b"), null, "a stored entry must never render as HTML");
    assert.ok(
      (await readPopup(page)).siteTexts.includes("<b>x</b>.com"),
      "the stored entry should appear as literal text",
    );

    // remove one site and then the rest until the empty state shows
    await removeSite(page, "new-site.test");
    await waitInPage(
      page,
      () => document.querySelector('#site-list li[data-site="new-site.test"]') === null,
      "new-site.test was never removed from the list",
    );
    assert.deepEqual(await storedSites(), [...TEST_BLOCKED_SITES, "<b>x</b>.com"]);

    for (const site of [...TEST_BLOCKED_SITES, "<b>x</b>.com"]) await removeSite(page, site);
    await waitInPage(
      page,
      () => !document.querySelector("#empty-state").hidden,
      "the empty state never showed",
    );
    const empty = await readPopup(page);
    assert.equal(empty.listShown, false, "the empty list should be hidden");
    assert.deepEqual(empty.sites, []);
    assert.deepEqual(await storedSites(), [], "every site should be removed from storage");
  });
});

describe("popup focus session switch", () => {
  it("starts a session: storage, ON badge and status text", options, async () => {
    extension = await launchExtension();
    const { page } = await extension.openPopup();

    await page.click("#session-toggle");
    await waitInPage(
      page,
      () => document.querySelector("#session-status").textContent === "Focus session: On",
      'the status never read "Focus session: On"',
    );
    assert.equal((await readPopup(page)).switchOn, true, "the switch should be on");

    const { focusActive, blockedSites } = await extension.getLocal();
    assert.equal(focusActive, true, "focusActive should be saved as true");
    assert.deepEqual(
      blockedSites,
      TEST_BLOCKED_SITES,
      "the switch must not touch the blocked list",
    );

    await extension.waitForBadge("ON");
    assert.deepEqual(
      await extension.evaluate(() => chrome.action.getBadgeBackgroundColor({})),
      [0x22, 0x51, 0xcc, 255], // #2251cc, the popup's accent
      "the badge should use the accent color",
    );
  });
});
