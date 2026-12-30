// Only the public Umami Website ID belongs in the page.
(() => {
  const website = document.currentScript.dataset.websiteId;
  const websiteId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  if (
    location.origin !== 'https://mkay1375.github.io' ||
    !['/jab/', '/jab/index.html'].includes(location.pathname) ||
    window !== window.top
  )
    return;

  function report(selector, message) {
    const output = document.querySelector(selector);
    if (output) output.value = message;
  }
  if (!websiteId.test(website)) {
    report('#view-result', 'Not configured');
    return;
  }
  document.querySelector('#website-privacy').hidden = false;
  if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) {
    report('#view-result', 'Privacy opt-out');
    report('#click-result', 'Privacy opt-out');
    return;
  }

  // Campaign tags are controlled vocabulary, never arbitrary visitor text.
  const tags = new URLSearchParams(location.search);
  function campaignCode(key, allowed) {
    const values = tags.getAll('utm_' + key);
    if (values.length !== 1) return '';
    const value = values[0].trim().toLowerCase();
    return allowed.includes(value) ? value : '';
  }
  function referringSite() {
    try {
      const ref = new URL(document.referrer);
      if (['http:', 'https:'].includes(ref.protocol) && ref.hostname !== location.hostname) {
        // Avoid paths, personal subdomains, IP addresses, ports and internal hostnames.
        const domain = ref.hostname.match(
          /(?:^|\.)([a-z][a-z0-9-]{0,31}\.(?:(?:co|com|org|net|ac)\.)?[a-z]{2,12})$/,
        )?.[1];
        if (domain && !/\.(?:local|lan|internal|test|localhost|invalid)$/.test(domain))
          return domain;
      }
    } catch {
      // A direct visit has no referrer.
    }
    return '';
  }
  const source = campaignCode('source', [
    'github',
    'linkedin',
    'reddit',
    'hackernews',
    'x',
    'producthunt',
    'bluesky',
    'mastodon',
    'youtube',
    'newsletter',
  ]);
  const medium = campaignCode('medium', ['referral', 'social', 'community', 'email', 'video']);
  const campaign = campaignCode('campaign', [
    'readme',
    'launch',
    'intro',
    'demo',
    'release',
    'vpn-test',
  ]);
  const domain = referringSite();
  const query = new URLSearchParams();
  if (source) query.set('utm_source', source);
  if (medium) query.set('utm_medium', medium);
  if (campaign) query.set('utm_campaign', campaign);

  // Use one sanitized landing URL and attribution for the entire document.
  const page = {
    website,
    hostname: location.hostname,
    url: '/jab/' + (query.toString() ? '?' + query : ''),
    title: 'JAB',
    tag: [source || domain || 'direct-or-unknown', medium, campaign].filter(Boolean).join('/'),
  };
  if (domain) page.referrer = 'https://' + domain + '/';

  function loadTracker() {
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://cloud.umami.is/script.js';
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.dataset.websiteId = website;
      script.dataset.autoTrack = 'false';
      script.dataset.domains = location.hostname;
      script.dataset.doNotTrack = 'true';
      script.dataset.fetchCredentials = 'omit';
      script.onload = () => resolve(window.umami);
      script.onerror = () => resolve(null);
      document.head.append(script);
    });
  }

  let ready;
  async function count(name) {
    const output = name ? '#click-result' : '#view-result';
    report(output, 'Loading tracker…');
    try {
      const tracker = await ready;
      if (!tracker?.track) return report(output, 'Tracker unavailable');
      // Supplying an object replaces Umami's default URL and full document referrer.
      const request = tracker.track(name ? { ...page, name } : { ...page });
      report(output, 'Tracker called');
      await request;
    } catch {
      report(output, 'Tracker unavailable');
    }
  }

  function downloadClick(event) {
    if (!event.isTrusted || event.defaultPrevented) return;
    if (event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
    const link = event.target.closest('.chooser .installs a[href]');
    if (!link) return;
    const placement = link.closest('#downloadDialog')
      ? 'dialog'
      : link.closest('#downloads')
        ? 'section'
        : '';
    if (!placement) return;
    const prefix = 'https://github.com/mkay1375/jab/releases/latest/download/JAB_';
    if (!link.href.startsWith(prefix)) return;
    const file = link.href.slice(prefix.length);
    const [stem, extension] = file.split('.');
    const builds = {
      dmg: ['aarch64', 'x86_64'],
      exe: ['x64-setup', 'arm64-setup'],
      AppImage: ['amd64', 'aarch64'],
      deb: ['amd64', 'arm64'],
      rpm: ['x86_64', 'aarch64'],
    };
    if (
      file !== stem + '.' + extension ||
      !Array.isArray(builds[extension]) ||
      !builds[extension].includes(stem)
    )
      return;
    const format = extension.toLowerCase();
    const os = format === 'dmg' ? 'macos' : format === 'exe' ? 'windows' : 'linux';
    const arch = ['aarch64', 'arm64'].includes(stem.replace('-setup', '')) ? 'arm64' : 'x64';
    count(['download_click', os, arch, format, placement].join('.'));
  }

  function start() {
    ready = loadTracker();
    count();
    document.addEventListener('click', downloadClick);
    document.addEventListener('auxclick', downloadClick);
  }
  if (document.prerendering) document.addEventListener('prerenderingchange', start, { once: true });
  else start();
})();
