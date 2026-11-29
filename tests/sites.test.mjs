// unit tests for the pure helpers in src/shared, sites.ts and url.ts
// they import the compiled files from dist/, so run them with `npm test`, which builds
// first. the end-to-end tests live in tests/e2e and don't run here

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isBlocked, normalizeSite } from "../dist/shared/sites.js";
import { DEFAULT_SETTINGS } from "../dist/shared/types.js";
import { getWebHostname } from "../dist/shared/url.js";

describe("normalizeSite", () => {
  const valid = [
    ["https://www.YouTube.com/watch?v=1", "youtube.com"],
    ["youtube.com", "youtube.com"],
    ["  Reddit.com  ", "reddit.com"],
    ["WWW.instagram.com", "instagram.com"],
    ["http://m.youtube.com", "m.youtube.com"],
    ["youtube.com:8080/path", "youtube.com"],
    ["https://youtube.com:443", "youtube.com"],
    ["youtube.com?x=1", "youtube.com"],
    ["youtube.com#top", "youtube.com"],
    ["youtube.com/", "youtube.com"],
    ["news.bbc.co.uk", "news.bbc.co.uk"],
    ["my-site.example.com", "my-site.example.com"],
    ["xn--bcher-kva.de", "xn--bcher-kva.de"],
  ];
  for (const [input, expected] of valid) {
    it(`${JSON.stringify(input)} -> ${expected}`, () => {
      assert.equal(normalizeSite(input), expected);
    });
  }

  const invalid = [
    "reddit", // no dot
    "",
    "   ",
    "www.", // nothing left after stripping www.
    "https://",
    "<b>x</b>.com",
    "<script>alert(1)</script>.com",
    "javascript:alert(1)",
    ".youtube.com", // leading dot
    "youtube.com.", // trailing dot
    "you..tube.com", // empty label
    "-bad.com", // label starts with a hyphen
    "bad-.com", // label ends with a hyphen
    "you tube.com",
    "user@youtube.com",
    "under_score.com",
    "bücher.de", // non ascii has to be typed as punycode
  ];
  for (const input of invalid) {
    it(`${JSON.stringify(input)} -> null`, () => {
      assert.equal(normalizeSite(input), null);
    });
  }
});

describe("isBlocked", () => {
  const sites = ["youtube.com", "reddit.com"];

  it("matches the site itself", () => assert.equal(isBlocked("youtube.com", sites), true));
  it("matches www. (getWebHostname keeps it)", () =>
    assert.equal(isBlocked("www.youtube.com", sites), true));
  it("matches other subdomains", () => assert.equal(isBlocked("m.youtube.com", sites), true));
  it("matches nested subdomains", () => assert.equal(isBlocked("a.b.reddit.com", sites), true));
  it("does not match a longer name with the same ending", () =>
    assert.equal(isBlocked("notyoutube.com", sites), false));
  it("does not match the site as a prefix", () =>
    assert.equal(isBlocked("youtube.com.evil.example", sites), false));
  it("does not match a different TLD", () => assert.equal(isBlocked("youtube.co", sites), false));
  it("does not match a parent domain", () =>
    assert.equal(isBlocked("youtube.com", ["m.youtube.com"]), false));
  it("matches nothing with an empty list", () => assert.equal(isBlocked("youtube.com", []), false));

  it("works with getWebHostname() output for the default sites", () => {
    const blocked = DEFAULT_SETTINGS.blockedSites;
    const hostOf = (url) => {
      const host = getWebHostname(url);
      assert.notEqual(host, null, url);
      return host;
    };
    assert.equal(isBlocked(hostOf("https://www.youtube.com/watch?v=1"), blocked), true);
    assert.equal(isBlocked(hostOf("https://www.instagram.com/"), blocked), true);
    assert.equal(isBlocked(hostOf("https://old.reddit.com/r/all"), blocked), true);
    assert.equal(isBlocked(hostOf("https://github.com/"), blocked), false);
  });
});
