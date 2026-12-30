// The site code is public. An empty value disables all tracking.
(() => {
  const code = document.currentScript.dataset.goatcounterSite;
  if (
    !code ||
    !/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/.test(code) ||
    location.origin !== 'https://mkay1375.github.io' ||
    !['/jab/', '/jab/index.html'].includes(location.pathname) ||
    window !== window.top
  )
    return;

  document.querySelector('#website-privacy').hidden = false;
  if (navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;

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
        if (domain && !/\.(?:local|lan|internal|test|localhost|invalid)$/.test(domain)) return domain;
      }
    } catch {
      // A direct visit has no referrer.
    }
    return 'direct-or-unknown';
  }
  const source =
    campaignCode('source', [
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
    ]) || referringSite();
  const medium = campaignCode('medium', ['referral', 'social', 'community', 'email', 'video']);
  const campaign = campaignCode('campaign', ['readme', 'launch', 'intro', 'demo', 'release']);
  const attribution = [source, medium, campaign].filter(Boolean).join(' | ');

  // The documented tracking pixel lets us omit raw URLs, query strings and screen size.
  function count(path, event) {
    const params = new URLSearchParams({
      p: path,
      r: attribution,
      e: String(event),
      ns: 'true',
      rnd: Math.random().toString(36).slice(2, 8),
    });
    if (navigator.webdriver) params.set('b', '153');
    fetch('https://' + code + '.goatcounter.com/count?' + params, {
      method: 'GET',
      mode: 'no-cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    }).catch(() => {});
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
      !Object.hasOwn(builds, extension) ||
      !builds[extension].includes(stem)
    )
      return;
    const format = extension.toLowerCase();
    const os = format === 'dmg' ? 'macos' : format === 'exe' ? 'windows' : 'linux';
    const arch = ['aarch64', 'arm64'].includes(stem.replace('-setup', '')) ? 'arm64' : 'x64';
    count(['download_click', os, arch, format, placement].join('.'), true);
  }

  function start() {
    count('/jab/', false);
    document.addEventListener('click', downloadClick);
    document.addEventListener('auxclick', downloadClick);
  }
  if (document.prerendering) document.addEventListener('prerenderingchange', start, { once: true });
  else start();
})();
