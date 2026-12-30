import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../analytics.js', import.meta.url), 'utf8');
const site = 'https://mkay1375.github.io/jab/';
const tag = '0123456789abcdef'.repeat(2);

function visit({
  siteTag = tag,
  url = site,
  navigator = {},
  framed = false,
  prerendering = false,
} = {}) {
  const scripts = [];
  const window = {};
  window.top = framed ? {} : window;
  const document = Object.assign(new EventTarget(), {
    currentScript: { dataset: { siteTag } },
    prerendering,
    createElement(name) {
      assert.equal(name, 'script');
      return { dataset: {} };
    },
    head: { append: (script) => scripts.push(script) },
  });
  runInNewContext(source, { location: new URL(url), document, navigator, window });
  return { scripts, document };
}

test('loads a single Cloudflare beacon on the JAB landing page with SPA tracking off', () => {
  for (const url of [site, site + 'index.html', site + '?utm_source=github#download']) {
    const { scripts } = visit({ url });
    assert.equal(scripts.length, 1);
    const [script] = scripts;
    assert.equal(script.src, 'https://static.cloudflareinsights.com/beacon.min.js');
    assert.equal(script.type, 'module');
    assert.deepEqual(JSON.parse(script.dataset.cfBeacon), { token: tag, spa: false });
  }
});

test('disabled tags, other sites, previews, frames and privacy opt-outs load no beacon', () => {
  for (const options of [
    { siteTag: '' },
    { siteTag: 'bad' },
    { url: 'http://localhost:3000/jab/' },
    { url: 'https://mkay1375.github.io/grand-theft-avocado/' },
    { url: site + 'other/' },
    { framed: true },
    { navigator: { doNotTrack: '1' } },
    { navigator: { globalPrivacyControl: true } },
  ]) {
    assert.equal(visit(options).scripts.length, 0);
  }
});

test('a prerender waits for activation and loads only once', () => {
  const { scripts, document } = visit({ prerendering: true });
  assert.equal(scripts.length, 0);
  document.dispatchEvent(new Event('prerenderingchange'));
  document.dispatchEvent(new Event('prerenderingchange'));
  assert.equal(scripts.length, 1);
});
