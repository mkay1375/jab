# JAB website

GitHub Pages serves [the JAB website](https://mkay1375.github.io/jab/) from the root of `gh-pages`. The branch contains static files and needs no build step. The [desktop app](https://github.com/mkay1375/jab/tree/main) lives on `main`.

## Website analytics

The production site uses [GoatCounter](https://mkay1375.goatcounter.com/). The `data-goatcounter-site` attribute in `index.html` holds the public site code `mkay1375`. Set it to an empty string to disable tracking. Keep API tokens and account credentials out of the website. Leave individual pageviews off in the dashboard.

The script only runs on `https://mkay1375.github.io/jab/` and its explicit `index.html` path. Update the origin and path checks, canonical URL, sharing metadata, sitemap, and README links if the site moves. Keep the logical reporting path stable.

### What gets counted

- One pageview under `/jab/` when the page loads. GoatCounter displays this as `/jab`. Navigation within the page, theme changes, OS tabs, opening the download dialog and playing either video or demo do not add pageviews.
- One event per activation of a direct installer link. Repeated clicks count. The event key is `download_click.<os>.<arch>.<format>.<placement>`, for example `download_click.macos.arm64.dmg.dialog`.
- OS values are `macos`, `windows` and `linux`. Architectures are `arm64` or `x64`. Formats are `dmg`, `exe`, `appimage`, `deb` and `rpm`. Placement is `dialog` or `section`. Keep the installer allowlist and tests in sync with `site.js`.
- Both use the [GoatCounter pixel endpoint](https://www.goatcounter.com/help/pixel) with session grouping disabled (`ns=true`, equivalent to [no_session](https://www.goatcounter.com/help/js)). Divide click events by pageviews to measure clicks per pageview. This can exceed 100%. The result does not measure unique users, completed downloads, installs or which version a latest-release link delivered. GitHub’s release asset counts cover requests from other sources too.

### Campaigns and privacy

The same `r` value accompanies the view and all clicks on that page. It joins the source, medium and campaign with `/`, skipping empty fields. Group each event by referrer to compare sources. Use short, public codes from the lists in `analytics.js`. For example, link to [the launch page on LinkedIn](https://mkay1375.github.io/jab/?utm_source=linkedin&utm_medium=social&utm_campaign=launch) or [the demo from GitHub](https://mkay1375.github.io/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme#board).

A recognized `utm_source` takes priority. Otherwise the script extracts a reduced external domain from the referrer, or records `direct-or-unknown`. Unrecognized or duplicate campaign parameters are ignored. Pageviews also send the validated campaign name in `q` for GoatCounter’s Campaigns report. Requests omit cookies, full URLs and raw query strings. The HTTP Referer header is limited to the public site origin. Do Not Track and Global Privacy Control disable counting. As with other web requests the service receives network information. Review [GoatCounter’s privacy policy](https://www.goatcounter.com/help/privacy).

### Verification

Run `node --test test/analytics.test.mjs` to check attribution, all twenty installer and placement combinations, repeat clicks, ignored actions and delivery results without contacting GoatCounter.

Open the [delivery check](https://mkay1375.github.io/jab/?utm_campaign=demo#analytics-check) to see the response for the pageview and the next installer click. The panel is only visible at `#analytics-check`. It uses the regular requests and respects privacy settings. The check can add real traffic to the demo campaign.

Select macOS and click Apple Silicon in the download section. Cancelling the file transfer is fine. Check the dashboard for `/jab` and `download_click.macos.arm64.dmg.section` with the same referrer. Allow at least [one reporting cycle](https://www.goatcounter.com/help/faq). HTTP 200 confirms a response from the collector. Automated browsers and some hosting networks can receive that response while being excluded from reports.
