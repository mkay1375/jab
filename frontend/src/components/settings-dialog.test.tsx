import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { briefingOff } from './settings-panels.tsx';
import { SettingsDialog } from './settings-dialog.tsx';
import { usePreferences } from '../lib/preferences.ts';
import type { BoardSnapshot } from '../lib/types.ts';

const persistence = vi.hoisted(() => ({
  values: new Map<string, string>(),
  writes: [] as string[],
  error: null as Error | null,
  barrier: null as Promise<void> | null,
}));
vi.mock('../../../public/preferences.js', () => ({
  preferenceStorage: {
    getItem: (key: string) => persistence.values.get(key) ?? null,
    setItem(key: string, value: string) {
      persistence.values.set(key, value);
      persistence.writes.push(key);
    },
    async whenSaved() {
      await persistence.barrier;
      if (persistence.error) throw persistence.error;
    },
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root;
let container: HTMLDivElement;
const saved = vi.fn();
function board(): BoardSnapshot {
  return {
    serverNow: Date.now(),
    historySince: 0,
    hasMore: false,
    loadedDays: 1,
    lastSync: null,
    refreshing: false,
    githubRefreshing: false,
    sources: {},
    columnLayout: null,
    pollSeconds: 60,
    tasks: [],
    instances: [{ id: 'demo', name: 'Codex', enabled: true, custom: false }],
    autoResolve: {
      enabled: false,
      resolvePulls: true,
      delaySeconds: 30,
      shortTaskSeconds: 120,
      maxUserMessages: 3,
    },
  };
}
function Harness({ snapshot }: { snapshot: BoardSnapshot }) {
  const [open, setOpen] = useState(true);
  const preferences = usePreferences();
  return (
    <>
      <button id="reopen" onClick={() => setOpen(true)}>
        Settings
      </button>
      <SettingsDialog
        board={snapshot}
        open={open}
        onClose={() => setOpen(false)}
        onSaved={saved}
        cardClick={preferences.cardClick}
        theme={preferences.theme}
        hoverActions={preferences.hoverActions}
        soundEnabled={preferences.soundEnabled}
        runtimeIndicator={preferences.runtimeIndicator}
        onPreferencesChange={preferences.onSaved}
        notify={() => {}}
      />
    </>
  );
}
const el = <T extends HTMLElement>(id: string) =>
  container.querySelector<T>(`#${id}`)!;
const click = (id: string) => act(() => el(id).click());
async function submit() {
  await act(() => {
    el('settings-form').dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  persistence.values.clear();
  persistence.writes = [];
  persistence.error = null;
  persistence.barrier = null;
  document.documentElement.dataset.theme = 'system';
  saved.mockReset();
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function () {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 200 })),
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('keeps unsaved controls through background snapshots and discards them on cancel', async () => {
  const snapshot = board();
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('card-click-details');
  await click('theme-dark');
  await click('runtime-off');
  await act(() =>
    root.render(
      <Harness snapshot={{ ...snapshot, lastSync: '2026-12-09T12:00:00Z' }} />,
    ),
  );
  expect(el<HTMLInputElement>('card-click-details').checked).toBe(true);
  expect(el<HTMLInputElement>('theme-dark').checked).toBe(true);
  expect(el<HTMLInputElement>('runtime-off').checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe('dark');
  await click('cancel-settings');
  expect(document.documentElement.dataset.theme).toBe('system');
  await click('reopen');
  expect(el<HTMLInputElement>('card-click-codex').checked).toBe(true);
  expect(el<HTMLInputElement>('theme-system').checked).toBe(true);
  expect(el<HTMLInputElement>('runtime-bar').checked).toBe(true);
  expect(saved).not.toHaveBeenCalled();
});

it('retains failed settings edits, then saves them in the existing endpoint order', async () => {
  let rejectSettings = true;
  const requests: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      requests.push({ path, body: JSON.parse(String(init?.body)) });
      if (path === '/api/settings' && rejectSettings) {
        rejectSettings = false;
        return new Response('{"error":"Please retry saving settings."}', {
          status: 503,
        });
      }
      return new Response('{}', { status: 200 });
    }),
  );
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('auto-resolve-enabled');
  await click('card-click-details');
  await click('theme-dark');
  await submit();
  expect(el('settings-error').textContent).toBe(
    'Please retry saving settings.',
  );
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(true);
  expect(el<HTMLInputElement>('auto-resolve-enabled').checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe('dark');
  await submit();
  expect(requests.map((request) => request.path)).toEqual([
    '/api/instances',
    '/api/settings',
    '/api/instances',
    '/api/settings',
  ]);
  expect(requests[3].body).toMatchObject({ autoResolve: { enabled: true } });
  expect(persistence.values.get('jab-card-click')).toBe('details');
  expect(persistence.values.get('jab-theme')).toBe('dark');
  expect(localStorage.getItem('jab-card-click')).toBeNull();
  expect(localStorage.getItem('jab-theme')).toBeNull();
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(saved).toHaveBeenCalledOnce();
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(false);
});

it('blocks dismissal and editing while the save request is pending', async () => {
  const pending = deferred<Response>();
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      ++reads === 1
        ? pending.promise
        : Promise.resolve(new Response('{}', { status: 200 })),
    ),
  );
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('sound-enabled');
  await submit();
  expect(el<HTMLButtonElement>('cancel-settings').disabled).toBe(true);
  expect(el<HTMLInputElement>('card-click-details').disabled).toBe(true);
  await act(() =>
    el('settings-dialog').dispatchEvent(
      new Event('cancel', { bubbles: false, cancelable: true }),
    ),
  );
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(true);
  await act(() => pending.resolve(new Response('{}', { status: 200 })));
});

it('returns from the compact settings list on Escape without losing the draft', async () => {
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('sound-enabled');
  await click('sections-open');
  expect(document.activeElement).toBe(el('tab-general'));
  await act(() =>
    el('tab-general').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(el('tab-mcp'));
  expect(el('general').hidden).toBe(false);
  await act(() =>
    el('settings-dialog').dispatchEvent(
      new Event('cancel', { cancelable: true }),
    ),
  );
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(true);
  expect(document.activeElement).toBe(el('sections-open'));
  expect(el<HTMLInputElement>('sound-enabled').checked).toBe(false);
  await click('sections-open');
  await click('tab-briefing');
  expect(document.activeElement).toBe(el('pane-title'));
  expect(el('pane-title').textContent).toBe('Daily briefing');
  expect(el('tab-briefing').getAttribute('aria-current')).toBe('page');
  expect(el('changes').textContent).toBe('1 unsaved change');
});

it('counts edits across settings sections and clears changes when values are restored', async () => {
  await act(() => root.render(<Harness snapshot={board()} />));
  const save = el('settings-form').querySelector<HTMLButtonElement>(
    'button[type=submit]',
  )!;
  expect(save.disabled).toBe(true);
  await click('sound-enabled');
  await click('tab-auto');
  expect(el('general').hidden).toBe(true);
  expect(el('auto').hidden).toBe(false);
  await click('auto-resolve-enabled');
  expect(el('changes').textContent).toBe('2 unsaved changes');
  await click('auto-resolve-enabled');
  await click('tab-general');
  expect(el<HTMLInputElement>('sound-enabled').checked).toBe(false);
  expect(el('changes').textContent).toBe('1 unsaved change');
  await click('sound-enabled');
  expect(save.disabled).toBe(true);
});

it('retains the preference draft after a durable save failure and requeues the selections on retry', async () => {
  persistence.error = new Error('Board preference request failed.');
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('card-click-details');
  await click('theme-dark');
  await submit();
  expect(el('settings-error').textContent).toBe(
    'Could not save board preferences. Check the board connection and try Save again.',
  );
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(true);
  expect(el<HTMLInputElement>('card-click-details').checked).toBe(true);
  expect(el<HTMLInputElement>('theme-dark').checked).toBe(true);
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(saved).not.toHaveBeenCalled();
  persistence.error = null;
  await submit();
  expect(persistence.writes).toEqual([
    'jab-card-click',
    'jab-theme',
    'jab-hover-actions',
    'jab-sound',
    'jab-runtime-indicator',
    'jab-card-click',
    'jab-theme',
    'jab-hover-actions',
    'jab-sound',
    'jab-runtime-indicator',
  ]);
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(false);
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(localStorage.getItem('jab-theme')).toBeNull();
});

it('keeps settings locked until the board acknowledges durable preference writes', async () => {
  const pending = deferred<void>();
  persistence.barrier = pending.promise;
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('card-click-details');
  await submit();
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(true);
  expect(el<HTMLButtonElement>('cancel-settings').disabled).toBe(true);
  expect(saved).not.toHaveBeenCalled();
  await act(() => pending.resolve());
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(false);
  expect(saved).toHaveBeenCalledOnce();
});

it('limits briefing generation to saved local instances and clears sharing on a switch', async () => {
  const snapshot = board();
  const base = snapshot.instances[0];
  snapshot.instances.push(
    { ...base, id: 'personal', name: 'Personal' },
    { ...base, id: 'wsl', name: 'Linux', distro: 'Demo' },
    { ...base, id: 'paused', name: 'Paused', enabled: false },
  );
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-briefing');
  const radios = Array.from(
    el('briefing').querySelectorAll<HTMLInputElement>('input[type=radio]'),
  );
  expect(radios.map((radio) => radio.value)).toEqual(['', 'demo', 'personal']);
  expect(radios[0].checked).toBe(true);
  expect(el<HTMLInputElement>('briefing-other').disabled).toBe(true);
  await act(() => radios[1].click());
  expect(el<HTMLInputElement>('briefing-context').checked).toBe(false);
  await click('briefing-context');
  await click('briefing-chats');
  await click('briefing-other');
  await act(() => radios[2].click());
  expect(el<HTMLInputElement>('briefing-other').checked).toBe(false);
  expect(el<HTMLInputElement>('briefing-chats').checked).toBe(false);
  expect(el<HTMLInputElement>('briefing-context').checked).toBe(false);
  await click('briefing-notes');
  await submit();
  expect(fetch).toHaveBeenCalledWith(
    '/api/briefing/settings',
    expect.objectContaining({
      body: JSON.stringify({
        ...briefingOff,
        instanceId: 'personal',
        notes: true,
      }),
    }),
  );
});

it('disables the briefing when its generator stops syncing and restores the draft on cancel', async () => {
  const snapshot = board();
  snapshot.briefing = {
    instanceId: 'demo',
    chats: true,
    notes: false,
    other: true,
  };
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-instances');
  await act(() =>
    el('instances').querySelector<HTMLInputElement>('.switch')!.click(),
  );
  await click('tab-briefing');
  expect(el<HTMLInputElement>('briefing-other').disabled).toBe(true);
  expect(el<HTMLInputElement>('briefing-other').checked).toBe(false);
  await click('cancel-settings');
  await click('reopen');
  await click('tab-briefing');
  expect(el<HTMLInputElement>('briefing-other').checked).toBe(true);
  // Opening the restored panel only reads the catalog. No draft was saved.
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    '/api/briefing/models',
    expect.objectContaining({ body: JSON.stringify({ instanceId: 'demo' }) }),
  );
});

it('separates generated chat visibility and auto-resolve and previews the saved defaults without sample durations', async () => {
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('tab-auto');
  const preview = () => el('auto').querySelector('.summary')!.textContent!;
  expect(preview()).toContain('Hidden');
  await act(() => el('consequences').querySelector('button')!.click());
  expect(document.activeElement).toBe(el('show-generated'));
  await click('show-generated');
  expect(el('tab-general').classList.contains('changed')).toBe(true);
  expect(el('tab-auto').classList.contains('changed')).toBe(false);
  await click('tab-auto');
  expect(preview()).toContain('Your chatStays open');
  expect(preview()).toContain('runningResolves in 30s');
  expect(preview()).toContain('completedTimer continues');
  await click('keep-running-open');
  expect(preview()).toContain('runningStays open');
  expect(preview()).toContain('completedResolves in 30s');
  expect(preview()).toContain('failed or waitingStays open');
  expect(preview()).not.toMatch(/45|sec|min/);
  await click('generated-enabled');
  expect(preview()).not.toContain('Resolves in');
  await click('generated-enabled');
  await click('keep-failed-open');
  expect(preview()).toContain('failedResolves in 30s');
  expect(preview()).toContain('waitingStays open');
  expect(el('changes').textContent).toBe('3 unsaved changes');
  await submit();
  const body = vi
    .mocked(fetch)
    .mock.calls.find(([path]) => path === '/api/settings')![1]?.body;
  expect(JSON.parse(String(body))).toMatchObject({
    autoResolve: {
      enabled: false,
      showGenerated: true,
      generatedEnabled: true,
      generatedDelaySeconds: 30,
      keepRunningOpen: true,
      keepFailedOpen: false,
      keepWaitingOpen: true,
    },
  });
});

it('keeps shared MCP permissions and excludes paused instances', async () => {
  const snapshot = board();
  const base = snapshot.instances[0];
  snapshot.instances.push(
    { ...base, id: 'linux', name: 'Linux', distro: 'Demo' },
    { ...base, id: 'paused', name: 'Paused', enabled: false },
  );
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-mcp');
  await click('mcp-enabled');
  await submit();
  expect(fetch).not.toHaveBeenCalled();
  const sources = () =>
    Array.from(
      el('mcp').querySelectorAll<HTMLInputElement>('[name=mcpInstance]'),
    );
  expect(sources().map((source) => source.value)).toEqual(['demo', 'linux']);
  await act(() => sources()[0].click());
  await click('mcp-notes');
  await act(() => sources()[1].click());
  expect(sources().every((source) => source.checked)).toBe(true);
  expect(el<HTMLInputElement>('mcp-notes').checked).toBe(true);
  await click('tab-instances');
  await act(() =>
    el('instances')
      .querySelector<HTMLInputElement>('[data-id=linux] .switch')!
      .click(),
  );
  await click('tab-mcp');
  expect(sources().map((source) => source.value)).toEqual(['demo']);
  expect(sources()[0].checked).toBe(true);
  await submit();
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => url === '/api/mcp/settings');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
    enabled: true,
    instanceIds: ['demo'],
    notes: true,
  });
});

it('separates MCP project grants by Git host', async () => {
  const snapshot = board();
  snapshot.tasks = ['github.com', 'git.example.org'].map((host) => ({
    id: host,
    instanceId: 'demo',
    title: 'Demo',
    repository: 'acme/demo',
    repositoryUrl: 'https://' + host + '/acme/demo',
  }));
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-mcp');
  await click('mcp-enabled');
  await act(() =>
    el('mcp').querySelector<HTMLInputElement>('input[value="demo"]')!.click(),
  );
  const projects = el('mcp').querySelector('.mcp-projects')!;
  expect(projects.textContent).toContain('https://github.com/acme/demo');
  expect(projects.textContent).toContain('https://git.example.org/acme/demo');
});

it('loads the selected instance catalog and saves model, grouping and display options independently', async () => {
  const snapshot = board();
  snapshot.briefing = {
    instanceId: 'demo',
    notes: false,
    other: false,
    chats: false,
  };
  await act(() => root.render(<Harness snapshot={snapshot} />));
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      models: [
        { slug: 'test-model', name: 'Test Model', efforts: ['low', 'high'] },
      ],
    }),
  );
  await click('tab-briefing');
  expect(fetch).toHaveBeenCalledWith(
    '/api/briefing/models',
    expect.objectContaining({ body: JSON.stringify({ instanceId: 'demo' }) }),
  );
  const change = async (id: string, value: string) =>
    act(() => {
      const select = el<HTMLSelectElement>(id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  await change('briefing-model', 'test-model');
  expect(el<HTMLSelectElement>('briefing-reasoning').value).toBe('');
  await change('briefing-reasoning', 'high');
  await change('briefing-style', 'detailed');
  await click('briefing-context');
  await click('briefing-group');
  await click('briefing-quiet');
  await submit();
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => url === '/api/briefing/settings');
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    ...snapshot.briefing,
    model: 'test-model',
    context: true,
    reasoning: 'high',
    style: 'detailed',
    group: false,
    quiet: true,
  });
});

it('opens a native disabled briefing without pending changes', async () => {
  const snapshot = board();
  snapshot.briefing = {
    instanceId: '',
    notes: false,
    other: false,
    chats: false,
    model: '',
    reasoning: 'medium',
    style: 'concise',
    group: true,
    quiet: false,
  };
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-briefing');
  expect(el('changes').textContent).toBe('');
  await click('tab-general');
  await click('theme-dark');
  await submit();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => url === '/api/briefing/settings'),
  ).toBe(false);
});

it('requires a new sharing selection after enabling a source alongside a briefing display change', async () => {
  const snapshot = board();
  snapshot.briefing = {
    ...briefingOff,
    instanceId: 'demo',
    other: true,
    notes: true,
  };
  snapshot.instances.push({
    ...snapshot.instances[0],
    id: 'second',
    name: 'Second',
    enabled: false,
  });
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-briefing');
  await click('briefing-quiet');
  await click('tab-instances');
  await act(() =>
    el('instances')
      .querySelector<HTMLInputElement>('[data-id=second] .switch')!
      .click(),
  );
  await click('tab-briefing');
  expect(el<HTMLInputElement>('briefing-other').disabled).toBe(true);
  expect(el<HTMLInputElement>('briefing-other').checked).toBe(false);
  await submit();
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => url === '/api/briefing/settings');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
    instanceId: 'demo',
    quiet: true,
    notes: true,
    other: false,
  });
});

it('renews ACP trust on edits and saves only the checked literal argv and proof', async () => {
  const check = {
    health: {
      installation: 'installed',
      authentication: 'unknown',
      history: 'unsupported',
      state: 'limited',
    },
    capabilities: { list: true, history: false },
    sessions: [],
    proof: 'checked',
  };
  vi.mocked(fetch).mockImplementation(async (path) =>
    Response.json(
      String(path).endsWith('/detect')
        ? { profiles: [] }
        : String(path).endsWith('/check')
          ? check
          : {},
    ),
  );
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('tab-instances');
  await click('add-agent');
  const setup = el('agent-setup');
  const button = (name: string) =>
    Array.from(setup.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(name),
    )!;
  await act(() => button('ACP agent').click());
  const fill = (selector: string, value: string) =>
    act(() => {
      const input = setup.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        selector,
      )!;
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(input),
        'value',
      )!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await fill(
    'input[placeholder="Absolute executable path"]',
    '/workspace/bin/peer',
  );
  const [load, trust] =
    setup.querySelectorAll<HTMLInputElement>('[type=checkbox]');
  await act(() => trust.click());
  await fill('textarea', '--stdio\nargument with spaces');
  expect(trust.checked).toBe(false);
  await act(() => trust.click());
  await act(() => load.click());
  expect(trust.checked).toBe(false);
  await act(() => trust.click());
  await fill(
    'input[placeholder="Absolute executable path"]',
    '/workspace/bin/other',
  );
  expect(button('Check access').disabled).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(() => trust.click());
  await act(() => button('Check access').click());
  expect(el('agent-title').textContent).toContain('Experimental');
  expect(setup.textContent).toContain('Titles only');
  const config = {
    version: 1,
    executable: '/workspace/bin/other',
    args: ['--stdio', 'argument with spaces'],
    readOnlyLoad: true,
  };
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body))).toEqual({
    harness: 'acp',
    config,
    trusted: true,
  });
  await act(() => button('Edit command').click());
  expect(button('Check access').disabled).toBe(true);
  await act(() =>
    setup.querySelectorAll<HTMLInputElement>('[type=checkbox]')[1].click(),
  );
  await act(() => button('Check access').click());
  await act(() => button('Add profile').click());
  await submit();
  const saved = vi
    .mocked(fetch)
    .mock.calls.find(([path]) => path === '/api/instances');
  const profile = JSON.parse(String(saved?.[1]?.body))[1];
  expect(profile).toMatchObject({ harness: 'acp', config, proof: 'checked' });
  expect(profile).not.toHaveProperty('trusted');
});

it('validates JSONL previews and retries a partial save without replaying the folder grant', async () => {
  let attempts = 0;
  vi.mocked(fetch).mockImplementation(async (path) => {
    if (path === '/api/agents/detect') return Response.json({ profiles: [] });
    if (path === '/api/agents/folder')
      return Response.json({ home: '/workspace/logs', grant: 'bound' });
    if (path === '/api/agents/preview')
      return ++attempts === 1
        ? Response.json({ error: 'Invalid mapping' }, { status: 400 })
        : Response.json({
            sessions: [],
            health: { history: 'empty', state: 'ready' },
            capabilities: { history: true, list: true },
            proof: 'mapped',
          });
    return Response.json({});
  });
  await act(() => root.render(<Harness snapshot={board()} />));
  await click('tab-instances');
  await click('add-agent');
  const setup = el('agent-setup');
  const button = (name: string) =>
    Array.from(setup.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(name),
    )!;
  await act(() => button('Custom JSONL').click());
  expect(button('Preview').disabled).toBe(true);
  await act(() => button('Choose folder').click());
  await act(() => button('Preview').click());
  expect(setup.querySelector('[role=alert]')?.textContent).toBe(
    'Invalid mapping',
  );
  expect(button('Add profile')).toBeUndefined();
  await act(() => button('Preview').click());
  expect(el('agent-title').textContent).toContain('Experimental');
  expect(setup.textContent).toContain('Valid mapping');
  await act(() => button('Add profile').click());
  await click('tab-general');
  await click('sound-enabled');
  const assigned = {
    id: 'logs',
    harness: 'jsonl',
    name: 'Local agent',
    custom: true,
    home: '/workspace/logs',
    enabled: true,
  };
  vi.mocked(fetch)
    .mockResolvedValueOnce(
      Response.json({ instances: [...board().instances, assigned] }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: 'Retry settings' }, { status: 503 }),
    );
  await submit();
  expect(el('settings-error').textContent).toBe('Retry settings');
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([path]) => path === '/api/instances');
  expect(JSON.parse(String(call?.[1]?.body))[1]).toMatchObject({
    home: '/workspace/logs',
    harness: 'jsonl',
    grant: 'bound',
    proof: 'mapped',
    config: {
      version: 1,
      pattern: '*.jsonl',
      id: 'session',
      time: 'at',
      project: 'cwd',
      title: '',
      role: 'role',
      message: 'text',
      status: 'state',
      running: 'busy',
    },
  });
  await submit();
  const writes = vi
    .mocked(fetch)
    .mock.calls.filter(([path]) => path === '/api/instances');
  expect(writes).toHaveLength(2);
  const retry = JSON.parse(String(writes[1][1]?.body))[1];
  expect(retry).toMatchObject({ id: assigned.id, harness: assigned.harness });
  expect(retry).not.toHaveProperty('grant');
  expect(retry).not.toHaveProperty('proof');
  expect(el<HTMLDialogElement>('settings-dialog').open).toBe(false);
});

it('reconnects only saved active profiles and preserves monitor identity when renaming and pausing', async () => {
  const snapshot = board();
  const profile = {
    id: 'monitor',
    name: 'Team',
    custom: true,
    enabled: true,
    harness: 'cursor' as const,
    home: '/workspace/profiles/cursor',
  };
  snapshot.instances.push(profile);
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-instances');
  const row = el('profiles').querySelector<HTMLElement>('[data-id=monitor]')!;
  await act(() =>
    row.querySelector<HTMLButtonElement>('.instance-name')!.click(),
  );
  const reconnect = row.querySelector<HTMLButtonElement>('.instance-action')!;
  await act(() => reconnect.click());
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/agents/reconnect');
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({
    id: 'monitor',
  });
  const input = row.querySelector<HTMLInputElement>('[name=name]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, 'Editor');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    row.querySelector<HTMLInputElement>('.switch')!.click();
  });
  expect(reconnect.disabled).toBe(true);
  expect(row.querySelector('[name=home]')).toBeNull();
  await submit();
  const call = vi
    .mocked(fetch)
    .mock.calls.find(([path]) => path === '/api/instances');
  expect(JSON.parse(String(call?.[1]?.body))[1]).toEqual({
    id: 'monitor',
    home: profile.home,
    name: 'Editor',
    harness: 'cursor',
    enabled: false,
  });
});

it.each(['cursor', 'codex'] as const)(
  'distinguishes %s metadata from unavailable history in previews',
  async (harness) => {
    const profile = {
      harness,
      id: '',
      home: '/workspace/agent',
      grant: 'bound',
      enabled: true,
      name: 'Team',
    };
    vi.mocked(fetch).mockImplementation(async (path) => {
      if (path === '/api/agents/detect')
        return Response.json({ profiles: [profile] });
      if (path === '/api/agents/preview')
        return Response.json({
          sessions: [
            {
              id: 'one',
              title: 'Review forms',
              status: 'unknown',
              messages: [],
            },
          ],
          health: {
            history: harness === 'cursor' ? 'unsupported' : 'available',
            state: 'limited',
          },
          capabilities: { history: harness === 'codex', list: true },
          proof: harness === 'cursor' ? 'listed' : undefined,
        });
      return Response.json({});
    });
    await act(() => root.render(<Harness snapshot={board()} />));
    await click('tab-instances');
    await click('add-agent');
    const setup = el('agent-setup');
    const button = (name: string) =>
      Array.from(setup.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(name),
      )!;
    await act(() => button(harness === 'cursor' ? 'Cursor' : 'Codex').click());
    expect(setup.textContent).toContain(
      harness === 'cursor' ? 'Titles only' : 'Summary only',
    );
    expect(button('Add profile').disabled).toBe(false);
    await act(() => button('Add profile').click());
    await submit();
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([path]) => path === '/api/instances');
    expect(JSON.parse(String(call?.[1]?.body))[1]).toMatchObject({
      home: profile.home,
      harness,
    });
  },
);

it('marks only non-Codex agents experimental in the chooser, setup and saved profiles', async () => {
  const snapshot = board();
  const names = {
    codex: 'Codex',
    claude: 'Claude Code',
    opencode: 'OpenCode',
    cursor: 'Cursor',
    jsonl: 'Custom JSONL',
    acp: 'ACP agent',
  };
  const harnesses = Object.keys(names) as (keyof typeof names)[];
  snapshot.instances.push(
    ...harnesses.map((harness) => ({
      id: harness,
      harness,
      name: 'Work',
      custom: true,
      enabled: true,
    })),
  );
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ profiles: [] }),
  );
  await act(() => root.render(<Harness snapshot={snapshot} />));
  await click('tab-instances');
  const rows = el('profiles');
  expect(rows.querySelector('[data-id="demo"]')!.textContent).not.toContain(
    'Experimental',
  );
  await click('add-agent');
  const setup = el('agent-setup');
  expect(el('agent-title').textContent).toBe('Add agent');
  for (const harness of harnesses) {
    const choice = Array.from(
      setup.querySelectorAll<HTMLButtonElement>('.agent-choice'),
    ).find((b) => b.textContent?.includes(names[harness]))!;
    const experimental = harness !== 'codex';
    const row = rows.querySelector('[data-id="' + harness + '"]')!;
    for (const element of [choice, row])
      expect(element.textContent?.includes('Experimental')).toBe(experimental);
    await act(() => choice.click());
    expect(el('agent-title').textContent?.includes('Experimental')).toBe(
      experimental,
    );
    await act(() =>
      setup.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click(),
    );
  }
});
