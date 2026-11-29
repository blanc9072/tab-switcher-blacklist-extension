// puppeteer config, read by npm install and by the e2e tests
// the tests run the full chrome for testing build since it can load extensions
// chrome-headless-shell can't, so its download is skipped

/** @type {import("puppeteer").Configuration} */
module.exports = {
  "chrome-headless-shell": { skipDownload: true },
};
