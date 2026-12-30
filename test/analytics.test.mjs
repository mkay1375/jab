import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../analytics.js', import.meta.url), 'utf8');
const site = 'https://mkay1375.github.io/jab/';
const base = 'https://github.com/mkay1375/jab/releases/latest/download/JAB_';

function visitor({
  code = 'fixture',
  url = site,
  referrer = '',
  navigator = {},
  blocked = false,
  status = 200,
  mime = 'image/gif',
} = {}) {
  const events = [];
  const outputs = { '#website-privacy': {}, '#view-result': {}, '#click-result': {} };
  const listeners = new Map();
  const window = {};
  window.top = window;
  const document = {
    currentScript: { dataset: { goatcounterSite: code } },
    referrer,
    querySelector: (selector) => outputs[selector],
    addEventListener(name, fn) {
      // Detect duplicate registration, including after a chooser update.
      assert.equal(listeners.has(name), false);
      listeners.set(name, fn);
    },
  };
  runInNewContext(source, {
    location: new URL(url),
    document,
    navigator,
    window,
    URL,
    URLSearchParams,
    fetch: async (target, options) => {
      const endpoint = new URL(target);
      events.push({ endpoint, options, params: Object.fromEntries(endpoint.searchParams) });
      if (blocked) throw Error('blocked');
      return { status, headers: new Headers({ 'Content-Type': mime }) };
    },
  });
  function click(file, panel = '#downloads', changes = {}) {
    const link = { href: base + file, closest: (selector) => selector === panel };
    const event = {
      type: 'click',
      button: 0,
      isTrusted: true,
      target: { closest: (selector) => (selector === '.chooser .installs a[href]' ? link : null) },
      ...changes,
    };
    listeners.get(event.type)?.(event);
  }
  return { events, click, listeners, outputs };
}

test('disabled, malformed, private browsing signals and off-site previews make no requests', () => {
  for (const settings of [
    { code: '' },
    { code: 'bad.host' },
    { url: 'http://localhost:3000/jab/' },
    { url: site + 'other/' },
    { navigator: { doNotTrack: '1' } },
    { navigator: { globalPrivacyControl: true } },
  ]) {
    const { events, click } = visitor(settings);
    click('aarch64.dmg');
    assert.equal(events.length, 0);
  }
});

test('one page view and one raw event per installer activation, with identical attribution', () => {
  const { events, click } = visitor({
    url: site + '?utm_source=GitHub&utm_medium=referral&utm_campaign=readme&ignored=private#board',
    referrer: 'https://example.org/secret',
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].params.p, '/jab/');
  assert.equal(events[0].params.e, 'false');
  const files = {
    'aarch64.dmg': 'macos.arm64.dmg',
    'x86_64.dmg': 'macos.x64.dmg',
    'arm64-setup.exe': 'windows.arm64.exe',
    'x64-setup.exe': 'windows.x64.exe',
    'amd64.AppImage': 'linux.x64.appimage',
    'aarch64.AppImage': 'linux.arm64.appimage',
    'amd64.deb': 'linux.x64.deb',
    'arm64.deb': 'linux.arm64.deb',
    'x86_64.rpm': 'linux.x64.rpm',
    'aarch64.rpm': 'linux.arm64.rpm',
  };
  for (const [file, key] of Object.entries(files)) {
    for (const [panel, place] of [
      ['#downloads', 'section'],
      ['#downloadDialog', 'dialog'],
    ]) {
      click(file, panel);
      assert.equal(events.at(-1).params.p, 'download_click.' + key + '.' + place);
      assert.equal(events.at(-1).params.e, 'true');
    }
  }
  assert.equal(events.length, 21);
  for (const { endpoint, params, options } of events) {
    assert.equal(endpoint.origin, 'https://fixture.goatcounter.com');
    assert.equal(endpoint.pathname, '/count');
    assert.equal(params.r, 'github/referral/readme');
    assert.equal(params.ns, 'true');
    const keys = ['e', 'ns', 'p', 'r', 'rnd'];
    if (params.e === 'false') {
      keys.push('q');
      assert.equal(params.q, 'utm_campaign=readme');
    }
    assert.deepEqual(Object.keys(params).sort(), keys.sort());
    assert.equal(options.method, 'POST');
    assert.equal(options.mode, 'cors');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'strict-origin');
    assert.equal(options.keepalive, true);
  }
});

test('fallback attribution drops private paths, unknown parameters and internal hosts', () => {
  for (const [referrer, expected] of [
    ['https://www.example.org/secret?q=private', 'example.org'],
    ['https://news.example.co.uk/article', 'example.co.uk'],
    [site, 'direct-or-unknown'],
    ['', 'direct-or-unknown'],
    ['https://10.2.3.4/', 'direct-or-unknown'],
    ['file:///private/doc', 'direct-or-unknown'],
  ]) {
    const { events } = visitor({
      url: site + '?utm_source=bad%40example.org&utm_medium=12345&utm_campaign=private',
      referrer,
    });
    assert.equal(events[0].params.r, expected);
    assert.equal(events[0].params.q, undefined);
  }
});

test('duplicate campaign tags are discarded and automated visits are marked', () => {
  const { events, click } = visitor({
    url: site + '?utm_campaign=demo&utm_campaign=readme&secret=private#analytics-check',
    navigator: { webdriver: true },
  });
  click('aarch64.dmg');
  for (const { params } of events) {
    assert.equal(params.b, '153');
    assert.equal(params.q, undefined);
    assert.equal(params.r, 'direct-or-unknown');
  }
});

test('delivery checks distinguish network, HTTP and privacy outcomes without retries', async () => {
  for (const [options, expected] of [
    [{}, 'HTTP 200'],
    [{ status: 202 }, 'Ignored · HTTP 202'],
    [{ status: 429 }, 'HTTP 429'],
    [{ mime: 'text/html' }, 'Unexpected response'],
    [{ blocked: true }, 'Blocked or offline'],
    [{ navigator: { globalPrivacyControl: true } }, 'Privacy opt-out'],
  ]) {
    const { click, events, outputs } = visitor(options);
    click('aarch64.dmg');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(outputs['#view-result'].value, expected);
    assert.equal(outputs['#click-result'].value, expected);
    assert.equal(events.length, options.navigator ? 0 : 2);
  }
});

test('repeated clicks count even when the network fails, other actions are ignored', () => {
  const { events, click } = visitor({ blocked: true });
  for (const name of ['SHA256SUMS', 'aarch64.dmg?secret', 'aarch64.dmg.sig', 'x86_64.zip', '../other'])
    click(name);
  click('aarch64.dmg', '#footer');
  click('aarch64.dmg', '#downloads', { isTrusted: false });
  click('aarch64.dmg', '#downloads', { type: 'auxclick', button: 2 });
  click('aarch64.dmg', '#downloads', { defaultPrevented: true });
  assert.equal(events.length, 1);
  click('aarch64.dmg');
  click('aarch64.dmg');
  click('aarch64.dmg', '#downloads', { type: 'auxclick', button: 1 });
  assert.equal(events.length, 4);
});
