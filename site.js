const $ = (s, p = document) => p.querySelector(s);
const $$ = (s, p = document) => Array.from(p.querySelectorAll(s));
const icon = (name) =>
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
$$('[data-icon]').forEach((node) => {
  node.outerHTML = icon(node.dataset.icon);
});

const film = $('#film');
const downloadDialog = $('#downloadDialog');
const mobileNav = $('#hamburger');
const states = [
  ['Open', 'CircleDot', 'blue'],
  ['On Hold', 'CirclePause', 'lilac'],
  ['Resolved', 'CircleCheck', 'green'],
];
const projects = [
  ['All projects', 'var(--accent)'],
  ['Storefront', '#7066ed'],
  ['Payments', '#19aa93'],
  ['Catalog API', '#e8933d'],
  ['Dashboard', '#dd73ac'],
];
const statuses = {
  run: ['Codex running', 'Loader', 'blue'],
  approve: ['Waiting for approval', 'CircleAlert', 'amber'],
  pr: ['PR open', 'GitPullRequest', 'lilac'],
  done: ['Turn completed', 'CheckCheck', 'green'],
  merged: ['PR merged', 'GitMerge', 'green'],
  closed: ['Marked resolved', 'Check', 'green'],
  read: ['Completed', 'CheckCheck', 'green'],
  hold: ['On hold', 'CirclePause', 'lilac'],
};
const agents = {
  codex: 'Codex',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  cursor: 'Cursor',
};
const emblem = (id) =>
  '<svg class="source-mark source-' + id + '" aria-hidden="true"><use href="#i-' + id + '"/></svg>';
const originals = [
  { agent: 'codex', project: 1, title: 'Fix checkout retries', state: 'run', time: 'Just now' },
  {
    agent: 'codex',
    project: 2,
    title: 'Add payment webhooks',
    state: 'approve',
    time: '4m',
    answer:
      'The webhook handler is ready. Can I run the integration tests against the local test database?',
  },
  { agent: 'claude', project: 3, title: 'Speed up product search', state: 'done', time: '11m' },
  { agent: 'cursor', project: 4, title: 'Polish empty states', state: 'hold', time: '18m' },
  { agent: 'opencode', project: 1, title: 'Add email receipts', state: 'read', time: '35m' },
  { agent: 'codex', project: 3, title: 'Cache product images', state: 'merged', time: '21m' },
  {
    agent: 'opencode',
    project: 4,
    title: 'Update the activity feed',
    state: 'closed',
    time: '41m',
  },
];
const tone = (key) => 'var(--' + key + ')';
const projectLabel = (t) =>
  '<span class="label" style="--project:' +
  projects[t.project][1] +
  '">' +
  icon('Folder') +
  projects[t.project][0] +
  '</span>';
function stat(t) {
  const [name, glyph, color] = statuses[t.state];
  return '<span class="stat" style="--tone:' + tone(color) + '">' + icon(glyph) + name + '</span>';
}
function makeCard(t) {
  return (
    '<div class="card ' +
    t.state +
    '">' +
    '<span class="meta">' +
    '<span class="by-agent">' +
    emblem(t.agent) +
    agents[t.agent] +
    '</span>' +
    projectLabel(t) +
    '<span class="stamp"></span></span>' +
    '<span class="card-title">' +
    t.title +
    '</span><span class="status">' +
    stat(t) +
    '<span class="time">' +
    t.time +
    '</span></span></div>'
  );
}

// Synthetic playback. One timeline drives the Codex thread, card and captions.
const demo = $('#board');
const columns = $('.board-columns', demo);
const groups = [
  [{ ...originals[2], state: 'read' }, originals[4]],
  [originals[3], { ...originals[1], state: 'hold' }],
  [originals[5], originals[6]],
];
columns.innerHTML = states
  .map(
    ([name, glyph, color], i) =>
      '<div class="lane' +
      (i === 1 ? ' hold' : '') +
      '">' +
      '<div class="lane-title"><span style="color:' +
      tone(color) +
      '">' +
      icon(glyph) +
      '</span>' +
      name +
      '<small>2</small></div>' +
      '<div class="stack">' +
      groups[i].map(makeCard).join('') +
      '</div></div>',
  )
  .join('');
columns.insertAdjacentHTML('beforeend', makeCard(originals[0]));
const liveCard = columns.lastElementChild;
const counts = $$('.lane-title small', columns);
const stacks = $$('.stack', columns);
const cursor = $('.arrow-cursor', demo);
const composer = $('.composer', demo);
const typed = $('.typed', demo);
const activity = $('.activity', demo);
const permission = $('.permission', demo);
const thread = $('.thread', demo);
const bubble = $('.bubble', demo);
const spark = $('.transfer', demo);
const caption = $('.caption', demo);
const timeline = $('.timeline div', demo);
const pauseBtn = $('#pause-demo');
const compact = matchMedia('(max-width: 650px)');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const duration = 18.5;
let elapsed = reduce.matches ? 6.7 : 0;
let paused = reduce.matches;
let onscreen = false;
let frameId, previousTime, lastPhase;

const phases = [
  // Start, player caption, Codex update, JAB status
  [0, 'Start a task in Codex', '', 'run'],
  [2.55, 'Send the request to Codex', 'Checking the checkout flow', 'run'],
  [3.15, 'JAB adds a card to Open', 'Checking the checkout flow', 'run'],
  [4.45, 'Codex updates the code', 'Fixed duplicate retries', 'run'],
  [5.7, 'JAB flags an approval request', 'Fixed duplicate retries', 'approve'],
  [7.95, 'Approve the tests in Codex', 'Running checkout tests', 'run'],
  [9.3, 'Codex prepares a pull request', 'Opening a pull request', 'run'],
  [10.5, 'JAB tracks pull request #48', 'Fixed duplicate retries', 'pr'],
  [12.2, 'PR merged', 'Fixed duplicate retries', 'merged'],
  [15.2, 'JAB moves the card to Resolved', 'Fixed duplicate retries', 'merged'],
];
function setPhase(phase) {
  const [start, label, update, status] = phase;
  caption.textContent = label;
  const busy = update && !update.startsWith('Fixed');
  activity.classList.toggle('busy', Boolean(busy));
  activity.innerHTML = (busy ? icon('Loader') : icon('Check')) + update;
  const isMerging = start === 12.2;
  liveCard.className = 'card focus-task ' + status + (isMerging ? ' merging' : '');
  liveCard.style.setProperty('--color', tone(statuses[status][2]));
  $('.stamp', liveCard).textContent = start >= 10.5 ? '#48' : '';
  $('.status', liveCard).innerHTML = stat({ state: status }) + '<span class="time">Just now</span>';
  composer.classList.toggle('followup', start > 0);
  composer.classList.toggle('finished', start >= 10.5);
  if (start > 0) typed.textContent = 'Ask for follow-up changes';
}
function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}
function reveal(node, p, rise = 0) {
  node.style.opacity = p;
  if (rise) node.style.transform = 'translateY(' + (1 - p) * rise + 'px)';
}
function pointAt(target, p, press) {
  if (cursor.parentElement !== target) target.append(cursor);
  cursor.style.opacity = Math.min(1, p * 3);
  cursor.style.transform =
    'translate(' + 26 * (1 - p) + 'px,' + 42 * (1 - p) + 'px) scale(' + (1 - 0.17 * press) + ')';
  target.style.transform = 'scale(' + (1 - 0.09 * press) + ')';
}
function transfer(p) {
  spark.style.opacity = Math.min(1, p * 5, (1 - p) * 5);
  if (p <= 0 || p >= 1) return;
  const origin = $('.duet', demo).getBoundingClientRect();
  const from = bubble.getBoundingClientRect();
  const target = stacks[0].parentElement.getBoundingClientRect();
  const x = from.right - 20;
  const y = compact.matches ? from.bottom : from.top + from.height / 2;
  const dx = target.x + 25 - x;
  const dy = $('.lane-title', columns).getBoundingClientRect().bottom + 38 - y;
  const arc = Math.sin(Math.PI * p) * 25;
  spark.style.transform =
    'translate(' +
    (x + dx * p - origin.x - 5 + (compact.matches ? arc : 0)) +
    'px,' +
    (y + dy * p - origin.y - 5 - (compact.matches ? 0 : arc)) +
    'px)';
}
function paint(t) {
  const progress = (at, length) => Math.min(1, Math.max(0, (t - at) / length));
  const ease = (at, length) => {
    const x = progress(at, length);
    return x * x * (3 - 2 * x);
  };
  const phase = phases.findLast(([at]) => at <= t);
  if (phase !== lastPhase) {
    setPhase(phase);
    lastPhase = phase;
  }
  timeline.style.transform = 'scaleX(' + t / duration + ')';
  const switching = t < 2.55 ? 1 - ease(2.48, 0.07) : ease(2.65, 0.34);
  const sent = ease(2.55, 0.44);
  const end = ease(17.85, 0.65);
  if (t < 2.55) {
    const words = bubble.textContent;
    setText(typed, words.slice(0, 3 + Math.floor(progress(0.1, 2.02) * (words.length - 3))));
  }
  const opening = ease(0, 0.27);
  reveal($('.welcome', demo), (1 - ease(2.36, 0.19)) * opening, -9);
  const shift = 'translateY(' + (sent - 1) * (compact.matches ? 35 : 100) + 'px)';
  composer.style.transform = shift;
  $('.workspace-line', demo).style.transform = shift;
  $('.workspace-line', demo).style.opacity = opening * (1 - end) * switching;
  composer.style.opacity = opening * (1 - end) * switching;
  reveal(thread, ease(2.55, 0.29) * (1 - end), 14);
  reveal(activity, ease(2.9, 0.35), 5);
  const approval = ease(5.62, 0.26) * (1 - ease(7.95, 0.22));
  reveal($('.edit', thread), ease(4.35, 0.32), 4);
  reveal(permission, approval, 6);
  reveal($('.report', thread), ease(9.2, 0.3), 5);
  reveal($('.pr-response', thread), ease(10.4, 0.29), 5);

  if (t < 2.6) {
    pointAt(
      $('.send', composer),
      ease(1.48, 0.78) * (1 - ease(2.55, 0.05)),
      ease(2.4, 0.12) * (1 - ease(2.52, 0.08)),
    );
  } else if (t >= 6.8 && t < 8.13) {
    pointAt(
      $('.allow', permission),
      ease(6.8, 0.85) * (1 - ease(7.95, 0.18)),
      ease(7.8, 0.12) * (1 - ease(7.92, 0.17)),
    );
  } else {
    cursor.style.opacity = 0;
    $('.allow', permission).style.transform = '';
    $('.send', composer).style.transform = '';
  }

  const enter = ease(3.02, 0.52);
  const resolve = ease(15.2, 0.83);
  const inOpen = enter * (1 - ease(15.27, 0.58));
  const inResolved = ease(15.27, 0.56) * (1 - end);
  stacks[0].style.transform = 'translateY(calc(var(--jump) * ' + inOpen + '))';
  stacks[2].style.transform = 'translateY(calc(var(--jump) * ' + inResolved + '))';
  setText(counts[0], inOpen > 0.5 ? '3' : '2');
  setText(counts[2], inResolved > 0.5 ? '3' : '2');
  liveCard.style.opacity = enter * (1 - end);
  liveCard.style.transform =
    'translate(calc((100% + var(--gap)) * (var(--n) - 1) * ' +
    resolve +
    '),' +
    ((1 - enter) * -8 - 12 * Math.sin(resolve * Math.PI)) +
    'px) scale(' +
    (1 - (1 - enter) * 0.1 - end * 0.05) +
    ')';
  if (t >= 12.2 && t < 15.2) {
    liveCard.style.setProperty('--resolved', progress(12.2, 3));
    setText(caption, 'PR merged · Resolving in ' + Math.ceil(15.2 - t) + 's');
  }
  transfer(ease(2.69, 0.55));
}

function tick(now) {
  if (previousTime !== undefined)
    elapsed = (elapsed + Math.min(100, now - previousTime) / 1000) % duration;
  previousTime = now;
  paint(elapsed);
  frameId = requestAnimationFrame(tick);
}
function syncPlayback() {
  cancelAnimationFrame(frameId);
  previousTime = undefined;
  const running = onscreen && !paused && !document.hidden && !film.open && !downloadDialog.open;
  demo.classList.toggle('frozen', !running);
  if (running) frameId = requestAnimationFrame(tick);
}
function playFrom(t, stop) {
  elapsed = t;
  paused = stop;
  pauseBtn.title = paused ? 'Play demo' : 'Pause demo';
  pauseBtn.setAttribute('aria-label', pauseBtn.title);
  pauseBtn.innerHTML = icon(paused ? 'Play' : 'Pause');
  paint(elapsed);
  syncPlayback();
}
pauseBtn.addEventListener('click', () => playFrom(elapsed, !paused));
$('#restart-demo').addEventListener('click', () => playFrom(0, false));
compact.addEventListener('change', () => paint(elapsed));
reduce.addEventListener('change', () => playFrom(reduce.matches ? 6.7 : 0, reduce.matches));
document.addEventListener('visibilitychange', syncPlayback);
for (const dialog of [film, downloadDialog]) dialog.addEventListener('close', syncPlayback);
playFrom(elapsed, paused);
new IntersectionObserver(
  ([entry]) => {
    onscreen = entry.isIntersecting && entry.intersectionRatio >= 0.18;
    syncPlayback();
  },
  { threshold: [0, 0.18] },
).observe($('.duet', demo));

let storyTimer;
function closeMenus() {
  $$('[data-menu]').forEach((b) => {
    b.setAttribute('aria-expanded', 'false');
    $('#' + b.dataset.menu).hidden = true;
  });
  mobileNav.setAttribute('aria-expanded', 'false');
  $('#nav').classList.remove('show');
  mobileNav.innerHTML = icon('Menu');
}
function setThemeUI() {
  $('#theme').innerHTML = icon({ system: 'Monitor', light: 'Sun', dark: 'Moon' }[preference]);
  $$('[data-color]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.color === preference)),
  );
}
setThemeUI();
const base = 'https://github.com/mkay1375/jab/releases/latest/download/JAB_';
const platforms = [
  [
    'macOS',
    'AppleMark',
    [
      ['Apple Silicon', 'aarch64.dmg', 'DMG'],
      ['Intel', 'x86_64.dmg', 'DMG'],
    ],
    'macOS 13 or later. Community builds use ad hoc signing without notarization.',
  ],
  [
    'Windows',
    'WindowsMark',
    [
      ['Intel or AMD', 'x64-setup.exe', 'x64 · EXE'],
      ['Windows on ARM', 'arm64-setup.exe', 'ARM64 · EXE'],
    ],
    'Windows 11 with WebView2. Community installers are unsigned.',
  ],
  [
    'Linux',
    'Terminal',
    [
      ['AppImage', 'amd64.AppImage', 'aarch64.AppImage'],
      ['DEB', 'amd64.deb', 'arm64.deb'],
      ['RPM', 'x86_64.rpm', 'aarch64.rpm'],
    ],
    'Requires GTK 3 and WebKitGTK 4.1. Linux packages are unsigned.',
  ],
];
const platform = navigator.userAgentData?.platform || navigator.platform;
const index = /mac/i.test(platform)
  ? 0
  : /win/i.test(platform)
    ? 1
    : /linux/i.test(platform)
      ? 2
      : 0;
const mobile =
  /iPhone|iPad|Android/i.test(navigator.userAgent) || (index === 0 && navigator.maxTouchPoints > 1);
$('#heroDownload').innerHTML =
  (mobile
    ? icon('Download') + 'Download JAB'
    : icon(platforms[index][1]) + 'Download for ' + platforms[index][0]) + icon('ChevronDown');
function choose(i, focus) {
  const [, , files, note] = platforms[i];
  const buttons = platforms
    .map(
      ([n, g], k) =>
        '<button data-os="' + k + '" aria-pressed="' + (k === i) + '">' + icon(g) + n + '</button>',
    )
    .join('');
  const links = files
    .map(([title, a, b]) =>
      i === 2
        ? '<div class="download-link">' +
          title +
          '<span class="arch"><a href="' +
          base +
          a +
          '" aria-label="Download ' +
          title +
          ' x64">x64 ' +
          icon('ArrowDown') +
          '</a><a href="' +
          base +
          b +
          '" aria-label="Download ' +
          title +
          ' ARM64">ARM64 ' +
          icon('ArrowDown') +
          '</a></span></div>'
        : '<a class="download-link" href="' +
          base +
          a +
          '">' +
          title +
          '<small>' +
          b +
          '</small>' +
          icon('Download') +
          '</a>',
    )
    .join('');
  $$('.chooser').forEach((field) => {
    field.innerHTML =
      '<div class="os" role="group" aria-label="Operating system">' +
      buttons +
      '</div><div class="installs">' +
      links +
      '</div><p class="install-note">' +
      note +
      ' <a target="_blank" rel="noopener" href="https://github.com/mkay1375/jab/blob/main/docs/setup.md">Setup instructions ↗</a></p>';
  });
  if (focus) $('[data-os="' + i + '"]', focus).focus({ preventScroll: true });
}
choose(index);
const examples = {
  codex: [0, 'I added a retry guard. Can I run the checkout tests?'],
  claude: [2, 'I cached the three repeated queries and added a test for cache expiry.'],
  opencode: [4, 'I added a receipt email and tested it with a sample order.'],
  cursor: [3, 'I added a first-run message and a link to create a project.'],
};
function agentPreview(dest) {
  dest.innerHTML =
    '<div class="agent-picker"><div class="picker-options" role="group" aria-label="Preview conversations by agent">' +
    Object.entries(agents)
      .map(
        ([id, name]) =>
          '<button type="button" data-agent="' + id + '">' + emblem(id) + name + '</button>',
      )
      .join('') +
    '</div><div class="example-chat" aria-live="polite"></div></div>';
  const buttons = $$('[data-agent]', dest);
  function show(id) {
    for (const button of buttons)
      button.setAttribute('aria-pressed', String(button.dataset.agent === id));
    const [n, excerpt] = examples[id];
    const task = originals[n];
    $('.example-chat', dest).innerHTML =
      '<div class="meta">' +
      projectLabel(task) +
      '<span>' +
      (id === 'codex' ? 'Codex' : 'Experimental · Read-only') +
      '</span></div><strong>' +
      task.title +
      '</strong><p>' +
      excerpt +
      '</p>';
  }
  buttons.forEach((button) => button.addEventListener('click', () => show(button.dataset.agent)));
  show('claude');
}
function story(i) {
  clearTimeout(storyTimer);
  $$('.steps button').forEach((b) =>
    b.setAttribute('aria-expanded', String(+b.dataset.step === i)),
  );
  const dest = $('.story-layer');
  dest.setAttribute('aria-hidden', String(i !== 3));
  $('#replay').hidden = i === 3;
  if (i === 3) agentPreview(dest);
  if (i === 0)
    dest.innerHTML =
      '<div class="sample-stack"><div class="mock-threads"><b>' +
      icon('MessagesSquare') +
      'Agent conversations</b>' +
      [0, 2, 3]
        .map((n) => '<span>' + emblem(originals[n].agent) + originals[n].title + '</span>')
        .join('') +
      '</div><div class="sample-cards">' +
      [0, 2, 3].map((n) => makeCard(originals[n])).join('') +
      '</div></div>';
  if (i === 1)
    dest.innerHTML =
      '<div class="sample"><div class="mini-head">' +
      icon('Bell') +
      ' Payments · Codex</div><strong>Add payment webhooks</strong><p>' +
      originals[1].answer +
      '</p><div class="mini-tag" style="--tone:var(--amber)">' +
      icon('CircleAlert') +
      'Waiting for approval</div></div>';
  if (i === 2) {
    dest.innerHTML =
      '<div class="sample"><div class="mini-head">' +
      icon('Folder') +
      ' Storefront · Codex · #48</div><strong>Fix checkout retries</strong><p class="merged">' +
      icon('GitMerge') +
      ' PR merged</p><div class="progress"></div><div class="mini-head" style="margin:5px 0 0">Resolving in 3s</div></div>';
    let remaining = 3;
    const countdown = () => {
      if (--remaining > 0) {
        $('.sample .mini-head:last-child').textContent = 'Resolving in ' + remaining + 's';
        storyTimer = setTimeout(countdown, 1000);
      } else {
        $('.progress').remove();
        $('.sample .mini-head:last-child').outerHTML =
          '<div class="mini-tag" style="--tone:var(--green)">' +
          icon('CircleCheck') +
          'Resolved</div>';
      }
    };
    storyTimer = setTimeout(countdown, 1000);
  }
}
story(0);
if ('IntersectionObserver' in window) {
  const appear = new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting) {
        if ($('.sample-stack')) story(0);
        appear.disconnect();
      }
    },
    { threshold: 0.45 },
  );
  appear.observe($('.story'));
}
film.addEventListener('close', () => {
  $('video').pause();
  $('video').currentTime = 0;
});
$$('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      d.close();
  }),
);
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, [data-download], [data-watch]');
  if (b?.dataset.menu) {
    const menu = $('#' + b.dataset.menu);
    const open = menu.hidden;
    closeMenus();
    menu.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    return;
  }
  if (b === mobileNav) {
    const open = !$('#nav').classList.contains('show');
    closeMenus();
    $('#nav').classList.toggle('show', open);
    b.setAttribute('aria-expanded', String(open));
    b.innerHTML = icon(open ? 'X' : 'Menu');
    return;
  }
  closeMenus();
  if (!b) return;
  const d = b.dataset;
  if ('color' in d) {
    preference = d.color;
    try {
      localStorage.setItem('jab-landing-color', preference);
    } catch {}
    applyTheme();
    setThemeUI();
    $('#theme').focus({ preventScroll: true });
  }
  if ('download' in d) {
    e.preventDefault();
    choose(index);
    downloadDialog.showModal();
    syncPlayback();
  }
  if ('watch' in d) {
    e.preventDefault();
    film.showModal();
    syncPlayback();
    $('video')
      .play()
      .catch(() => {});
  }
  if ('close' in d) b.closest('dialog').close();
  if ('os' in d) choose(+d.os, b.closest('.chooser'));
  if ('step' in d) story(+d.step);
  if (b.id === 'replay') story(+$('.steps [aria-expanded=true]').dataset.step);
});
document.addEventListener('focusin', (e) => {
  if (!e.target.closest('.popover-wrap') && !e.target.closest('header')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const active = $('[data-menu][aria-expanded=true]');
    if (active || $('#nav').classList.contains('show')) {
      e.preventDefault();
      closeMenus();
      (active || mobileNav).focus();
    }
  }
});

const support = $('#agent-support');
function revealSupport() {
  support.open = true;
}
if (location.hash === '#agent-support') revealSupport();
window.addEventListener('hashchange', () => {
  if (location.hash === '#agent-support') revealSupport();
});
