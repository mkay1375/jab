(() => {
  const token = document.currentScript.dataset.siteTag;
  if (
    !/^[a-f0-9]{32}$/.test(token) ||
    location.origin !== 'https://mkay1375.github.io' ||
    !['/jab/', '/jab/index.html'].includes(location.pathname) ||
    window !== window.top ||
    navigator.doNotTrack === '1' ||
    navigator.globalPrivacyControl === true
  )
    return;

  function start() {
    const script = document.createElement('script');
    script.type = 'module';
    script.async = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.dataset.cfBeacon = JSON.stringify({ token, spa: false });
    document.head.append(script);
  }

  if (document.prerendering) document.addEventListener('prerenderingchange', start, { once: true });
  else start();
})();
