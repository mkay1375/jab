# JAB website

GitHub Pages serves [the JAB website](https://mkay1375.github.io/jab/) from the root of `gh-pages`. The branch contains static files and needs no build step. The [desktop app](https://github.com/mkay1375/jab/tree/main) lives on `main`.

## Website analytics

[Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/) measures visits, referring sites and page performance. In the Cloudflare dashboard, select `mkay1375.github.io` and filter **Path** to `/jab/` to separate JAB from other projects on this host. Include `/jab/index.html` if you want to count explicit index URLs too.

The public site tag is in `index.html`. Leave `data-site-tag` empty to disable collection. Never put API credentials in the site. The beacon runs only on the production landing page, outside frames, and respects Do Not Track and Global Privacy Control. In-page navigation does not trigger additional views.

[Cloudflare does not report custom events or UTM campaigns](https://developers.cloudflare.com/web-analytics/faq/). For installer downloads across all sources, see the [release assets](https://api.github.com/repos/mkay1375/jab/releases/latest) and their `download_count` values.

Run `node --test test/analytics.test.mjs` to check the loader without contacting Cloudflare. On the live site, check the browser network panel for the beacon script and a successful POST to `cloudflareinsights.com/cdn-cgi/rum`.
