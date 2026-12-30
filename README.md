# JAB website

GitHub Pages serves [the JAB website](https://mkay1375.github.io/jab/) from the root of `gh-pages`. The branch contains static files and needs no build step. The [desktop app](https://github.com/mkay1375/jab/tree/main) lives on `main`.

## Website analytics

The [JAB dashboard in Umami Cloud](https://cloud.umami.is/analytics/eu/websites/5f2934c9-ee36-4d61-9b6a-97e264df7504) tracks the landing page on `mkay1375.github.io`. The `data-website-id` attribute on the `analytics.js` script in `index.html` holds the public Website ID. Set it to an empty string to disable collection. Keep credentials and API keys out of this site.

The integration loads the [official tracker](https://docs.umami.is/docs/tracker-configuration) with automatic tracking disabled, so adding a second tracker snippet would double-count visits. Only the production landing page and its explicit `index.html` path are eligible. Update the origin and path checks, canonical URL, sharing metadata, sitemap, and README links if the site moves.

### What gets counted

- One pageview under `/jab/` per actual page load. In-page navigation, theme changes, OS tabs, opening the download dialog and playing either video or demo do not add pageviews. Use **Views** to check reloads. A single visitor can have multiple views.
- One [event](https://docs.umami.is/docs/track-events) per direct installer activation. Repeated clicks count. The name is `download_click.<os>.<arch>.<format>.<placement>`, for example `download_click.macos.arm64.dmg.dialog`.
- OS values are `macos`, `windows` and `linux`. Architectures are `arm64` or `x64`. Formats are `dmg`, `exe`, `appimage`, `deb` and `rpm`. Placement is `dialog` or `section`. Keep the installer allowlist and tests in sync with `site.js`.

Divide total installer clicks by pageviews for clicks per view. This can exceed 100%. The ratio does not measure unique users, completed downloads, installs or which release a latest link delivered. GitHub’s release asset counts cover requests from other sources too.

### Campaigns and privacy

The [tracking calls](https://docs.umami.is/docs/tracker-functions) share a sanitized page path, referring domain and tag. The tag combines source, medium and campaign with `/`, skipping empty fields. Source uses a recognized `utm_source`, then the reduced external referrer domain, then `direct-or-unknown`. Compare click events by tag. Use the approved codes in `analytics.js`, for example [a LinkedIn launch](https://mkay1375.github.io/jab/?utm_source=linkedin&utm_medium=social&utm_campaign=launch) or [a GitHub README link](https://mkay1375.github.io/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme#board).

The page only includes recognized, non-duplicate campaign codes in the tracking URL. It omits arbitrary query parameters, fragments, referrer paths, and personal identifiers. Do Not Track and Global Privacy Control prevent loading the tracker. As with other web requests the service receives network information. Review [Umami’s privacy policy](https://umami.is/privacy).

### Verification

Run `node --test test/analytics.test.mjs` to check attribution, all twenty installer and placement combinations, repeat clicks, ignored actions and tracker failures without contacting Umami.

For a VPN test, open the [tracking check](https://mkay1375.github.io/jab/?utm_campaign=vpn-test#analytics-check) in a new tab. Select macOS and click Apple Silicon in the download section. Cancelling the transfer is fine. Check Realtime in Umami for `/jab/` and `download_click.macos.arm64.dmg.section` with the same tag. The panel only confirms the browser called the tracker. Filters, opt-outs and connectivity can affect reporting. Exclude the `vpn-test` campaign from marketing reports. The label comes from this link and does not detect whether visitors use a VPN.
