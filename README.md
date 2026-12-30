# JAB website

GitHub Pages serves [the JAB website](https://mkay1375.github.io/jab/) from the root of `gh-pages`. The branch contains static files and needs no build step. The [desktop app](https://github.com/mkay1375/jab/tree/main) lives on `main`.

## Website analytics

Tracking stays off while `data-goatcounter-site` is empty in `index.html`. To enable it, create a hosted [GoatCounter](https://www.goatcounter.com/signup) site for this project. Set that attribute to the public site code from the account’s counting endpoint, the part before `.goatcounter.com/count`. Keep API tokens and account credentials out of the website. Leave individual pageviews off in the dashboard.

The script only runs on `https://mkay1375.github.io/jab/` and its explicit `index.html` path. Update the origin and path checks, canonical URL, sharing metadata, sitemap, and README links if the site moves. Keep the logical reporting path stable.

### What gets counted

- One pageview under `/jab/` when the page loads. Navigation within the page, theme changes, OS tabs, opening the download dialog and playing either video or demo do not add pageviews.
- One event per activation of a direct installer link. Repeated clicks count. The event key is `download_click.<os>.<arch>.<format>.<placement>`, for example `download_click.macos.arm64.dmg.dialog`.
- OS values are `macos`, `windows` and `linux`. Architectures are `arm64` or `x64`. Formats are `dmg`, `exe`, `appimage`, `deb` and `rpm`. Placement is `dialog` or `section`. Keep the installer allowlist and tests in sync with `site.js`.
- Both use the [GoatCounter pixel endpoint](https://www.goatcounter.com/help/pixel) with session grouping disabled (`ns=true`, equivalent to [no_session](https://www.goatcounter.com/help/js)). Divide click events by pageviews to measure clicks per pageview. This can exceed 100%. The result does not measure unique users, completed downloads, installs or which version a latest-release link delivered. GitHub’s release asset counts cover requests from other sources too.

### Campaigns and privacy

The same `r` value accompanies the view and all clicks on that page. It joins the source, medium and campaign with ` | `, skipping empty fields. Group each event by referrer to compare sources. Use short, public codes from the lists in `analytics.js`. For example, link to [the launch page on LinkedIn](https://mkay1375.github.io/jab/?utm_source=linkedin&utm_medium=social&utm_campaign=launch) or [the demo from GitHub](https://mkay1375.github.io/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme#board).

A recognized `utm_source` takes priority. Otherwise the script extracts a reduced external domain from the referrer, or records `direct-or-unknown`. Unrecognized or duplicate campaign parameters are ignored. Requests omit cookies, full URLs, raw query strings, and the HTTP Referer header. Do Not Track and Global Privacy Control disable counting. As with other web requests the service receives network information. Review [GoatCounter’s privacy policy](https://www.goatcounter.com/help/privacy).

### Verification

Run `node --test test/analytics.test.mjs` to check attribution, the twenty installer and placement combinations, repeat clicks, ignored actions and disabled states without contacting GoatCounter. After activation, verify a pageview and a click from a tagged link in the dashboard.
