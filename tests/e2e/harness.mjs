// shared setup for the end-to-end tests in this folder
// it starts a local web server with fake sites and a chrome for testing instance with
// the built extension from dist/ installed, then drives the extension through its
// service worker, its popup page and the overlay in each tab
//
// not a test file. `node --test` only runs files matching its default patterns such as
// *.test.mjs and "test:e2e" only runs *.e2e.mjs, so this never runs on its own

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import puppeteer, { TimeoutError } from "puppeteer";

const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
const MANIFEST = JSON.parse(readFileSync(path.join(DIST, "manifest.json"), "utf8"));

/** tag name of the overlay's host element, HOST_TAG in src/content/overlay.ts */
export const OVERLAY = "tab-switcher-blacklist-overlay";
/** every test starts with this blocked list instead of the real site defaults */
export const TEST_BLOCKED_SITES = ["blocked.test", "other-blocked.test"];
/** per test limit so a stuck browser fails the test instead of hanging the run */
export const TEST_TIMEOUT_MS = 60_000;

/** how long to wait for something that should happen */
const WAIT_MS = 10_000;
/** how often to check a condition again while waiting */
const POLL_MS = 50;
/** how long expectNoWarning watches a page, see there */
const QUIET_MS = 750;
/** prefix on every service worker log line, LOG_PREFIX in service-worker.ts */
const LOG_PREFIX = "[Tab Switcher Blacklist]";

// ---------- fake sites ----------

/**
 * starts a web server on 127.0.0.1 that answers for any hostname. chrome is launched
 * with a host resolver rule that sends every *.test hostname here, so blocked.test,
 * sub.blocked.test, safe.test and the rest are all this server on a random free port
 *
 * every page names its host and path. ?link=<url> adds <a id="link"> to it
 */
export async function startTestSites() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://placeholder");
    const title = escapeHtml(`${request.headers.host ?? ""}${url.pathname}`);
    const link = url.searchParams.get("link");
    const body = link ? `<a id="link" href="${escapeHtml(link)}">Follow link</a>` : "";
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>${body}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());

  return {
    /** url of pathname on the fake site host, for example url("blocked.test", "/a") */
    url: (host, pathname = "/") => `http://${host}:${port}${pathname}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// ---------- the browser and extension ----------

/**
 * launches chrome for testing with a new temporary profile, installs dist/ and attaches
 * to its service worker. puppeteer creates the profile per launch and deletes it on close
 *
 * @param {object} [options]
 * @param {string[] | null} [options.blockedSites] what to store as blockedSites once the
 *   extension has saved its defaults. null keeps the defaults
 * @param {boolean} [options.developerMode] turn on developer mode in chrome://extensions
 *   first. reloadExtension needs it
 */
export async function launchExtension({
  blockedSites = TEST_BLOCKED_SITES,
  developerMode = false,
} = {}) {
  const browser = await puppeteer.launch({
    // new headless mode runs the full chrome, which supports extensions
    // set E2E_HEADFUL=1 to watch the tests in a visible window instead
    headless: process.env.E2E_HEADFUL !== "1",
    // as in chrome's "Test service worker termination with Puppeteer" guide. chrome for
    // testing 158 also installed the extension over the default websocket
    pipe: true,
    enableExtensions: true,
    // fail a stuck devtools call after 20 s instead of puppeteer's default 180 s
    protocolTimeout: 20_000,
    // send every *.test hostname to the local test server. the port stays in the url
    // https upgrades leave these urls alone and assertHttp checks that, so no flag needed
    args: ["--host-resolver-rules=MAP *.test 127.0.0.1"],
  });
  try {
    // launch with enableExtensions: true and then call installExtension, as puppeteer's
    // extension guide shows. it waits for the install and returns the id
    const id = await browser.installExtension(DIST);
    const extension = new ExtensionUnderTest(browser, id);
    await extension.attachWorker();
    if (developerMode) await extension.enableDeveloperMode();

    // onInstalled saves the defaults. wait for that or it could overwrite what's set next
    await extension.waitInWorker(
      async () => (await chrome.storage.local.get("blockedSites")).blockedSites !== undefined,
      "the extension never saved its default settings",
    );
    if (blockedSites) await extension.setLocal({ blockedSites });
    return extension;
  } catch (error) {
    await browser.close();
    throw error;
  }
}

/** the extension in one test browser. launchExtension returns one */
class ExtensionUnderTest {
  /** every line the service worker logged, oldest first, across worker restarts */
  logs = [];
  /** @type {import("puppeteer").Target | undefined} */
  #target;
  /** @type {import("puppeteer").WebWorker | undefined} */
  #worker;

  /**
   * @param {import("puppeteer").Browser} browser
   * @param {string} id
   */
  constructor(browser, id) {
    this.browser = browser;
    this.id = id;
    this.popupUrl = `chrome-extension://${id}/${MANIFEST.action.default_popup}`;
    this.workerUrl = `chrome-extension://${id}/${MANIFEST.background.service_worker}`;
  }

  /** closes the browser, which also deletes its temporary profile */
  async close() {
    await this.browser.close();
  }

  // ----- service worker -----

  /**
   * attaches to the extension's service worker and records its console output. after
   * stopWorker or reloadExtension it waits for a worker other than the previous one
   */
  async attachWorker() {
    const previous = this.#target;
    this.#target = await this.browser.waitForTarget(
      (target) =>
        target !== previous &&
        target.type() === "service_worker" &&
        target.url() === this.workerUrl,
      { timeout: WAIT_MS },
    );
    this.#worker = await this.#target.worker();
    this.#worker.on("console", (message) => this.logs.push(message.text()));
  }

  /**
   * stops the service worker the way chrome's guide "Test service worker termination
   * with Puppeteer" does. WebWorker.close sends Target.closeTarget. chrome starts a new
   * worker for the next extension event, so call attachWorker after that
   */
  async stopWorker() {
    const target = this.#target;
    await this.#worker?.close();
    await waitUntil(
      () => !this.browser.targets().includes(target),
      `the service worker didn't stop\n${this.recentLogs()}`,
    );
  }

  /**
   * reloads the extension with chrome.runtime.reload from its own service worker and
   * attaches to the new worker. needs launchExtension({ developerMode: true }) because
   * with developer mode off chrome reloads an unpacked extension as disabled. its pages
   * then fail with ERR_BLOCKED_BY_CLIENT and no new worker starts
   */
  async reloadExtension() {
    // reload a moment later so this call's reply gets out before the worker goes away
    await this.evaluate(() => {
      setTimeout(() => chrome.runtime.reload(), 100);
    });
    await this.attachWorker();
  }

  /**
   * turns on developer mode with its switch in chrome://extensions as a user would
   * the selector follows chrome's own page markup, so a future chrome may move it
   */
  async enableDeveloperMode() {
    const page = await this.browser.newPage();
    try {
      await page.goto("chrome://extensions");
      const toggle = await page.waitForSelector(
        "extensions-manager >>> extensions-toolbar >>> #devMode",
        { timeout: WAIT_MS },
      );
      assert.ok(toggle, "couldn't find the Developer mode switch in chrome://extensions");
      if (!(await toggle.evaluate((input) => input.checked))) await toggle.click();
      await waitInPage(page, (input) => input.checked, "Developer mode didn't turn on", toggle);
    } finally {
      await page.close();
    }
  }

  /** runs fn in the service worker and returns its result, which must be json serializable */
  evaluate(fn, ...args) {
    assert.ok(this.#worker, "not attached to a service worker");
    return this.#worker.evaluate(fn, ...args);
  }

  /**
   * waits until predicate returns a truthy value and returns that value. predicate runs
   * in the service worker and may be async. on timeout it fails with description and
   * the recent logs
   */
  async waitInWorker(predicate, description, ...args) {
    assert.ok(this.#worker, "not attached to a service worker");
    try {
      const handle = await this.#worker.waitForFunction(
        predicate,
        { polling: POLL_MS, timeout: WAIT_MS },
        ...args,
      );
      return await handle.jsonValue();
    } catch (error) {
      if (error instanceof TimeoutError) assert.fail(`${description}\n${this.recentLogs()}`);
      throw error;
    }
  }

  // storage goes through the service worker since test pages can't use chrome.storage

  getLocal() {
    return this.evaluate(() => chrome.storage.local.get(null));
  }

  getSession() {
    return this.evaluate(() => chrome.storage.session.get(null));
  }

  setLocal(items) {
    return this.evaluate((values) => chrome.storage.local.set(values), items);
  }

  /** starts a focus session the way the popup does, by storing focusActive */
  startFocusSession() {
    return this.evaluate(() => chrome.storage.local.set({ focusActive: true }));
  }

  /** starts a session while safeTab is active and waits until it counts as the safe tab */
  async startSessionOn(safeTab) {
    await this.startFocusSession();
    await this.waitForSafeTab(safeTab.tabId);
  }

  badgeText() {
    return this.evaluate(() => chrome.action.getBadgeText({}));
  }

  waitForBadge(text) {
    return this.waitInWorker(
      async (expected) => (await chrome.action.getBadgeText({})) === expected,
      `the badge never read ${JSON.stringify(text)}`,
      text,
    );
  }

  /** waits until the service worker has recorded tabId as the tab to go back to */
  waitForSafeTab(tabId) {
    return this.waitInWorker(
      async (id) => (await chrome.storage.session.get("lastSafeTabId")).lastSafeTabId === id,
      `tab ${tabId} was never recorded as the last safe tab`,
      tabId,
    );
  }

  /** waits until the service worker has recorded that hostname was dismissed in tabId */
  waitForDismissal(tabId, hostname) {
    return this.waitInWorker(
      async (id, host) =>
        (await chrome.storage.session.get("dismissedHosts")).dismissedHosts?.[id] === host,
      `the dismissal of ${hostname} in tab ${tabId} was never recorded`,
      tabId,
      hostname,
    );
  }

  /** waits until tabId is the active tab of the last focused window */
  waitForActiveTab(tabId) {
    return this.waitInWorker(
      async (id) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        return tab?.id === id;
      },
      `tab ${tabId} never became the active tab`,
      tabId,
    );
  }

  // ----- service worker logs -----

  /** a position in the log, to wait for lines logged after it */
  logMark() {
    return this.logs.length;
  }

  /** waits for a log line containing text after mark */
  async waitForLog(text, mark) {
    await waitUntil(
      () => this.logs.slice(mark).some((line) => line.includes(text)),
      `the service worker never logged "${text}"\n${this.recentLogs()}`,
    );
  }

  /** waits until the service worker starts checking tabId after mark, for any trigger */
  waitForCheck(tabId, mark) {
    return this.waitForLog(`: tab ${tabId} -> `, mark);
  }

  /** the last 15 log lines, for failure messages */
  recentLogs() {
    const lines = this.logs.slice(-15).map((line) => line.replace(LOG_PREFIX, "").trim());
    return `Recent service worker logs:\n    ${lines.join("\n    ") || "(none)"}`;
  }

  // ----- tabs -----

  /**
   * opens a new tab, which becomes the active tab, loads url if given and returns the
   * puppeteer page with its chrome.tabs id
   */
  async openTab(url) {
    const knownIds = await this.evaluate(async () =>
      (await chrome.tabs.query({})).map((tab) => tab.id),
    );
    const page = await this.browser.newPage();
    const tabId = await this.waitInWorker(
      async (known) => (await chrome.tabs.query({})).find((tab) => !known.includes(tab.id))?.id,
      "the new tab never showed up in chrome.tabs",
      knownIds,
    );
    if (url) await navigate(page, url);
    return { page, tabId };
  }

  /** brings tab to the front and waits until the service worker starts checking it */
  async switchTo(tab) {
    const mark = this.logMark();
    await tab.page.bringToFront();
    await this.waitForCheck(tab.tabId, mark);
  }

  /** opens the popup page in a new tab and waits until it has drawn the blocked list */
  async openPopup() {
    const tab = await this.openTab();
    await tab.page.goto(this.popupUrl);
    await waitInPage(
      tab.page,
      () =>
        !document.querySelector("#site-list").hidden ||
        !document.querySelector("#empty-state").hidden,
      "the popup never drew its blocked list",
    );
    return tab;
  }

  // ----- the warning overlay -----

  /** waits for exactly one warning overlay on page and checks that it names hostname */
  async waitForWarning(page, hostname) {
    await waitInPage(
      page,
      (tag) => document.querySelector(tag) !== null,
      `no warning appeared on ${page.url()}\n${this.recentLogs()}`,
      OVERLAY,
    );
    assert.equal(await overlayCount(page), 1, `expected exactly one warning on ${page.url()}`);
    const text = await page.$eval(`${OVERLAY} >>> .card`, (card) => card.textContent);
    assert.match(text, /Stay focused/, "the warning has no heading");
    assert.ok(text.includes(hostname), `the warning should name ${hostname}, but says: ${text}`);
  }

  /** waits until page shows no warning overlay */
  async waitForNoWarning(page) {
    await waitInPage(
      page,
      (tag) => document.querySelector(tag) === null,
      `the warning on ${page.url()} never went away\n${this.recentLogs()}`,
      OVERLAY,
    );
  }

  /**
   * asserts that page shows no warning now and for the next QUIET_MS
   *
   * the one fixed wait in these tests, since proving something doesn't happen takes a
   * time window. callers first wait for the service worker to log that it's checking the
   * tab, so the window only has to cover the rest of that check, a couple of storage reads
   */
  async expectNoWarning(page, why) {
    const deadline = Date.now() + QUIET_MS;
    do {
      if ((await overlayCount(page)) > 0) {
        assert.fail(`unexpected warning on ${page.url()}: ${why}\n${this.recentLogs()}`);
      }
      await delay(POLL_MS);
    } while (Date.now() < deadline);
  }
}

// ---------- pages ----------

/** loads url in page and checks chrome didn't switch it to https */
export async function navigate(page, url) {
  await page.goto(url, { waitUntil: "load" });
  assertHttp(page, url);
}

/** fails clearly if chrome upgraded a test url to https, which the test server can't serve */
export function assertHttp(page, requested) {
  assert.equal(
    new URL(page.url()).protocol,
    "http:",
    `Chrome loaded ${page.url()} instead of ${requested} (HTTPS upgrade?)`,
  );
}

/**
 * waits until predicate returns a truthy value. predicate runs in the page and may be
 * async. polls on a timer instead of animation frames, which background tabs don't run
 */
export async function waitInPage(page, predicate, description, ...args) {
  try {
    const handle = await page.waitForFunction(
      predicate,
      { polling: POLL_MS, timeout: WAIT_MS },
      ...args,
    );
    return await handle.jsonValue();
  } catch (error) {
    if (error instanceof TimeoutError) assert.fail(description);
    throw error;
  }
}

/** how many overlay host elements page has. more than one means a duplicate warning */
export function overlayCount(page) {
  return page.$$eval(OVERLAY, (hosts) => hosts.length);
}

/**
 * clicks the overlay button labeled label, "Back to work" or "Dismiss". the overlay
 * uses an open shadow root, which puppeteer's ">>>" combinator reaches into
 * active tab only since clicks wait on rendering and background tabs don't render
 */
export async function clickWarningButton(page, label) {
  for (const button of await page.$$(`${OVERLAY} >>> button`)) {
    if ((await button.evaluate((element) => element.textContent)) === label) {
      await button.click();
      return;
    }
  }
  assert.fail(`the warning on ${page.url()} has no "${label}" button`);
}

// ---------- popup ----------

/** reads what the popup shows */
export function readPopup(page) {
  return page.evaluate(() => {
    const visible = (selector) => !document.querySelector(selector).hidden;
    return {
      status: document.querySelector("#session-status").textContent,
      switchOn: document.querySelector("#session-toggle").checked,
      sites: Array.from(document.querySelectorAll("#site-list li"), (item) => item.dataset.site),
      siteTexts: Array.from(
        document.querySelectorAll("#site-list .site-list__domain"),
        (domain) => domain.textContent,
      ),
      listShown: visible("#site-list"),
      emptyShown: visible("#empty-state"),
      error: visible("#site-error") ? document.querySelector("#site-error").textContent : null,
      input: document.querySelector("#site-input").value,
    };
  });
}

/**
 * types text into the popup's site field, replacing what's there, and presses enter
 * it only uses focus and the keyboard so it also works when the popup is a background tab
 */
export async function submitSite(page, text) {
  await page.$eval("#site-input", (input) => {
    input.focus();
    input.select();
  });
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

/**
 * presses the "Remove" button next to site with focus and enter, so it also works when
 * the popup is a background tab
 */
export async function removeSite(page, site) {
  const focused = await page.$$eval(
    "#site-list li",
    (items, wanted) => {
      const item = items.find((candidate) => candidate.dataset.site === wanted);
      item?.querySelector("button")?.focus();
      return item !== undefined;
    },
    site,
  );
  assert.ok(focused, `the popup lists no ${site} to remove`);
  await page.keyboard.press("Enter");
}

// ---------- helpers ----------

/** polls condition in node until it returns true, failing with description after WAIT_MS */
async function waitUntil(condition, description) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(description);
    await delay(POLL_MS);
  }
}
