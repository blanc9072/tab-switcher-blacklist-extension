# tab-switcher-blacklist-extension

When you're working at your computer, it's really easy to just mindlessly switch tabs on chrome to a site like youtube, instagram, or reddit, which kills your productivity. I am building a lightweight Chrome extension that detects when you switch to a distracting site during focus sessions and provides a popup warning to redirect your attention.

## What it does

- You turn on a focus session from the toolbar popup.
- During a focus session, going to a blocked site covers the page with a stay focussed warning.
- The blocked list starts with youtube.com, instagram.com and reddit.com. That was just for me; more websites can be added. If you paste a subdomain the extension defaults to the domain behind it.
- Back to work takes you to the last tab that wasn't on a blocked site.
- There's a dismiss button that lets you dismiss the warning. This may not be such a good idea for a productivity app. I might remove it.

## Install

You need Node.js and Google Chrome.

```sh
npm install
npm run build
```

Then open chrome://extensions, turn on Developer mode, click Load unpacked and pick the dist folder.

After you change the code, run `npm run build` again and click reload on the extension's card.

Earlier distributions came with a puppeteer test to verify extention worked, but I didn't need it anymore. There wasnt really a point to it in hindsight.

## Use

It's pretty self explanatory and easy to use. It has two features: turn on and add a blocked site.
