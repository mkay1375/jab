import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../analytics.js', import.meta.url), 'utf8');
const site = 'https://mkay1375.github.io/jab/';
const base = 'https://github.com/mkay1375/jab/releases/latest/download/JAB_';

const website = randomUUID();
const settle = () => new Promise((resolve) => setImmediate(resolve));

function visitor({
  id = website,
  url = site,
  referrer = '',
  navigator = {},
  delayed = false,
  failed = false,
  framed = false,
  prerendering = false,
} = {}) {
  const events = [];
  const outputs = { '#website-privacy': {}, '#view-result': {}, '#click-result': {} };
  const listeners = new Map();
  const scripts = [];
  const window = {
    umami: {
      async track(payload) {
        events.push(payload);
        if (failed) throw Error('failed');
      },
    },
  };
  window.top = framed ? {} : window;
  const document = {
    currentScript: { dataset: { websiteId: id } },
    prerendering,
    createElement(tag) {
      assert.equal(tag, 'script');
      return { dataset: {} };
    },
    head: {
      append(script) {
        scripts.push(script);
        if (!delayed) script.onload();
      },
    },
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
  return { events, click, listeners, outputs, scripts };
}

test('disabled, malformed, private browsing signals and off-site previews make no requests', async () => {
  for (const settings of [
    { id: '' },
    { id: 'bad.host' },
    { framed: true },
    { url: 'http://localhost:3000/jab/' },
    { url: site + 'other/' },
    { navigator: { doNotTrack: '1' } },
    { navigator: { globalPrivacyControl: true } },
  ]) {
    const { events, click, scripts } = visitor(settings);
    click('aarch64.dmg');
    await settle();
    assert.equal(scripts.length, 0);
    assert.equal(events.length, 0);
  }
});

test('one page view and one raw event per installer activation, with identical attribution', async () => {
  const { events, click, scripts } = visitor({
    url: site + '?utm_source=GitHub&utm_medium=referral&utm_campaign=readme&ignored=private#board',
    referrer: 'https://example.org/secret',
  });
  await settle();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, 'https://cloud.umami.is/script.js');
  assert.equal(scripts[0].dataset.autoTrack, 'false');
  assert.equal(scripts[0].dataset.websiteId, website);
  assert.equal(scripts[0].dataset.domains, 'mkay1375.github.io');
  assert.equal(scripts[0].dataset.fetchCredentials, 'omit');
  assert.equal(scripts[0].referrerPolicy, 'no-referrer');
  assert.equal(events.length, 1);
  assert.equal(events[0].name, undefined);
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
      await settle();
      assert.equal(events.at(-1).name, 'download_click.' + key + '.' + place);
    }
  }
  assert.equal(events.length, 21);
  for (const { name, ...page } of events) {
    assert.deepEqual(page, {
      website,
      hostname: 'mkay1375.github.io',
      title: 'JAB',
      url: '/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme',
      referrer: 'https://example.org/',
      tag: 'github/referral/readme',
    });
  }
});

test('fallback attribution drops private paths, unknown parameters and internal hosts', async () => {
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
    await settle();
    assert.equal(events[0].tag, expected);
    assert.equal(events[0].url, '/jab/');
    assert.equal(
      events[0].referrer,
      expected === 'direct-or-unknown' ? undefined : 'https://' + expected + '/',
    );
  }
});

test('a late script preserves an early installer click and rejects duplicate UTM tags', async () => {
  const { events, click, scripts } = visitor({
    url: site + '?utm_campaign=demo&utm_campaign=readme&secret=private#analytics-check',
    delayed: true,
  });
  click('aarch64.dmg');
  assert.equal(events.length, 0);
  scripts[0].onload();
  await settle();
  assert.deepEqual(
    events.map((e) => e.name),
    [undefined, 'download_click.macos.arm64.dmg.section'],
  );
  assert.ok(events.every((e) => e.url === '/jab/' && e.tag === 'direct-or-unknown'));
});

test('VPN test traffic has one explicit campaign on the view and click', async () => {
  const { events, click } = visitor({ url: site + '?utm_campaign=vpn-test#analytics-check' });
  click('aarch64.dmg');
  await settle();
  assert.equal(events.length, 2);
  assert.equal(events[1].name, 'download_click.macos.arm64.dmg.section');
  for (const event of events) {
    assert.equal(event.url, '/jab/?utm_campaign=vpn-test');
    assert.equal(event.tag, 'direct-or-unknown/vpn-test');
  }
});

test('a prerender makes no requests until activation', async () => {
  const { scripts, listeners, events } = visitor({ prerendering: true });
  assert.equal(scripts.length, 0);
  listeners.get('prerenderingchange')();
  await settle();
  assert.equal(events.length, 1);
});

test('blocked scripts and opt-outs do not claim delivery or retry', async () => {
  for (const [options, expected] of [
    [{ delayed: true }, 'Tracker unavailable'],
    [{ navigator: { globalPrivacyControl: true } }, 'Privacy opt-out'],
  ]) {
    const { click, events, outputs, scripts } = visitor(options);
    click('aarch64.dmg');
    scripts[0]?.onerror();
    await settle();
    assert.equal(outputs['#view-result'].value, expected);
    assert.equal(outputs['#click-result'].value, expected);
    assert.equal(events.length, 0);
  }
});

test('repeated clicks count even when the network fails, other actions are ignored', async () => {
  const { events, click, outputs } = visitor({ failed: true });
  for (const name of [
    'SHA256SUMS',
    'aarch64.dmg?secret',
    'aarch64.dmg.sig',
    'x86_64.zip',
    '../other',
  ])
    click(name);
  click('aarch64.dmg', '#footer');
  click('aarch64.dmg', '#downloads', { isTrusted: false });
  click('aarch64.dmg', '#downloads', { type: 'auxclick', button: 2 });
  click('aarch64.dmg', '#downloads', { defaultPrevented: true });
  await settle();
  assert.equal(events.length, 1);
  click('aarch64.dmg');
  click('aarch64.dmg');
  click('aarch64.dmg', '#downloads', { type: 'auxclick', button: 1 });
  await settle();
  assert.equal(events.length, 4);
  assert.equal(outputs['#click-result'].value, 'Tracker unavailable');
});
