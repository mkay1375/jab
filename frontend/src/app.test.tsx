import * as cardMotion from './lib/card-motion.ts';
import markdown from 'react-markdown';
import { reportPreferenceStatus } from './lib/preference-errors.ts';
import { preferenceStorage } from '../../public/preferences.js';
import { resetTestPreferences } from './test/preference-storage.ts';
import { act, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { BoardApp, boardView, TaskFocusBoundary } from './app.tsx';
import { boardEntries } from '../../public/board-model.js';
import type { BoardSnapshot, TaskEntry } from './lib/types.ts';
import type { TaskSurfaceProps } from './components/task-card.tsx';

vi.mock('react-markdown', { spy: true });
const data = vi.hoisted(() => ({
  board: undefined as BoardSnapshot | undefined,
  realCards: false,
  sync: { text: 'Connecting…', busy: false },
  load: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  applyBoard: vi.fn(),
}));
vi.mock('./lib/board-query.ts', () => ({ useBoard: () => data }));
vi.mock('./components/recent-projects.tsx', () => ({
  RecentProjects: () => null,
}));
vi.mock('./components/task-card.tsx', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./components/task-card.tsx')>();
  function TaskCard({ entry, onEditingChange }: TaskSurfaceProps) {
    const [editing, setEditing] = useState(false);
    useEffect(() => {
      onEditingChange?.(editing);
      return () => {
        if (editing) onEditingChange?.(false);
      };
    }, [editing, onEditingChange]);
    return (
      <li
        className="task-card"
        data-highlight-key={`chat:${entry.task.id}`}
        data-task-id={entry.task.id}
      >
        <span>{entry.task.title}</span>
        <button className="edit" onClick={() => setEditing(true)}>
          Edit
        </button>
        {editing && (
          <button className="cancel" onClick={() => setEditing(false)}>
            Finish editing
          </button>
        )}
      </li>
    );
  }
  return {
    TaskCard: (props: TaskSurfaceProps) =>
      data.realCards ? <actual.TaskCard {...props} /> : <TaskCard {...props} />,
    TaskListEntry: ({ entry }: TaskSurfaceProps) => (
      <div className="list-entry">{entry.task.title}</div>
    ),
  };
});
vi.mock('./components/task-detail.tsx', () => ({ TaskDetail: () => null }));
vi.mock('./components/settings-dialog.tsx', () => ({
  SettingsDialog: ({
    open,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
  }) => (
    <dialog id="settings-dialog" open={open}>
      <button id="test-close-settings" onClick={onClose}>
        Close
      </button>
    </dialog>
  ),
}));
vi.mock('./components/project-finder.tsx', () => ({
  ProjectFinder: ({
    open,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
  }) => (
    <dialog id="project-finder" open={open}>
      <button onClick={onClose}>Close</button>
    </dialog>
  ),
}));

function snapshot(): BoardSnapshot {
  const now = Math.floor(Date.now() / 1000);
  return {
    serverNow: Date.now(),
    historySince: 0,
    hasMore: false,
    loadedDays: 1,
    lastSync: null,
    refreshing: false,
    githubRefreshing: false,
    sources: {},
    pollSeconds: 60,
    instances: [{ id: 'demo', name: 'Codex', enabled: true, custom: false }],
    columnLayout: {
      collapsedColumns: ['later', 'resolved'],
      revision: 1,
      widthMode: 'full',
    },
    autoResolve: {
      enabled: false,
      resolvePulls: true,
      delaySeconds: 30,
      shortTaskSeconds: 120,
      maxUserMessages: 3,
    },
    tasks: [
      {
        id: 'first',
        instanceId: 'demo',
        title: 'Review navigation',
        codexStatus: 'Codex running',
        project: 'demo-project',
        projectFolder: '/workspace/demo-project',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'second',
        instanceId: 'demo',
        title: 'Review settings',
        codexStatus: 'Waiting for input',
        project: 'other-project',
        projectFolder: '/workspace/other-project',
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
async function render() {
  await act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <BoardApp />
      </QueryClientProvider>,
    ),
  );
}
const el = <T extends HTMLElement>(selector: string) =>
  container.querySelector<T>(selector)!;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  resetTestPreferences();
  data.realCards = false;
  data.board = undefined;
  reportPreferenceStatus(null, '');
  data.load.mockClear();
  data.refresh.mockClear();
  data.applyBoard.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduced-motion'),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            columnLayout: {
              collapsedColumns: ['later', 'resolved'],
              revision: 1,
              widthMode: 'full',
            },
          }),
        ),
    ),
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(() => root.unmount());
  client.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;
});
it('mounts the shell before data and waits for the server layout before seeding', async () => {
  await render();
  expect(el('#board')).toBeTruthy();
  expect(el('#sidebar-resize')).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  data.board = snapshot();
  await render();
  expect(el('#task-total').textContent).toMatch(/^2 tasks/);
  expect(fetch).not.toHaveBeenCalled();
  expect(el('#board').firstElementChild).toBe(el('#lane-todo'));
  expect(container.querySelector('#rail [aria-label="Todos"]')).toBeNull();
  expect(el('#lane-later').classList.contains('column-collapsed')).toBe(true);
  await act(() => el('#mobile-menu').click());
  expect(
    el('#rail').parentElement?.classList.contains('sidebar-collapsed'),
  ).toBe(false);
});
it('waits for discovery before reporting no matches and retries incomplete dates', async () => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  data.board = {
    ...snapshot(),
    historySince: today.getTime() / 1000,
    hasMore: true,
  };
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const extended = {
    ...data.board,
    historySince: yesterday.getTime() / 1000,
    historyStatus: 'loading' as const,
  };
  const request = vi.mocked(fetch);
  request.mockRejectedValueOnce(new Error('Offline'));
  request.mockResolvedValueOnce(Response.json(extended));
  request.mockResolvedValueOnce(Response.json(extended));
  await render();
  await act(() => el('#status-trigger').click());
  await act(() => el('#date-row').click());
  await act(() => el('.preset-dates button:nth-child(2)').click());
  expect(el('#status-result-count').textContent).toContain('0 tasks so far');
  expect(el('#status-no-results').hidden).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  await act(() => el('#done-status').click());
  expect(el('.date-coverage').textContent).toContain('Results are incomplete');
  expect(el('#status-no-results').hidden).toBe(true);
  await act(() => el('.date-coverage button').click());
  expect(data.applyBoard).toHaveBeenCalledWith(extended);
  data.board = extended;
  await render();
  expect(el('.date-coverage').textContent).toContain('Loading older tasks');
  expect(el('#status-no-results').hidden).toBe(true);

  // The window expanded, but a profile failed to finish scanning it.
  data.board = { ...extended, historyStatus: 'failed' };
  await render();
  await act(() => el('.date-coverage button').click());
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2]).toEqual(request.mock.calls[0]);
  data.board = { ...extended, historyStatus: null };
  await render();
  expect(el('.date-coverage')).toBeNull();
  expect(el('#status-no-results').hidden).toBe(false);
  await act(() => el('#status-no-results button').click());
  expect(el('#task-total').textContent).toContain('2 tasks');
  expect(el<HTMLInputElement>('#today-only').checked).toBe(true);
});

it('cancels a wider preview without losing the applied date or loading history', async () => {
  data.board = {
    ...snapshot(),
    historySince: Date.now() / 1000,
    hasMore: true,
  };
  await render();
  await act(() => el('#status-trigger').click());
  await act(() => el('#date-row').click());
  await act(() => el('.preset-dates button').click());
  await act(() => el('#done-status').click());
  expect(el<HTMLInputElement>('#today-only').disabled).toBe(true);
  await act(() => el('#edit-dates').click());
  await act(() => el('.preset-dates button:nth-child(4)').click());
  await act(() => el('#back-to-filters').click());
  expect(el('#date-row').textContent).toContain('Last 30 days');
  await act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(el('#edit-dates').textContent).toContain('Today');
  expect(fetch).not.toHaveBeenCalled();
  await act(() => el('#remove-date').click());
  expect(el<HTMLInputElement>('#today-only').checked).toBe(true);
});

it('restores a confirmed day once when the history window advances overnight', async () => {
  const start = new Date(2026, 2, 8);
  const next = new Date(2026, 2, 9);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(+start);
  data.board = { ...snapshot(), historySince: +start / 1000 };
  await render();
  await act(() => el('#status-trigger').click());
  await act(() => el('#date-row').click());
  await act(() => el('.day-grid [aria-current="date"]').click());
  await act(() => el('#done-status').click());
  expect(fetch).not.toHaveBeenCalled();

  // An unconfirmed longer range must not be used by the automatic refill.
  await act(() => el('#edit-dates').click());
  await act(() => el('.preset-dates button:nth-child(4)').click());
  clock.mockReturnValue(+next);
  data.board = { ...data.board, historySince: +next / 1000 };
  await render();
  expect(fetch).not.toHaveBeenCalled();
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Offline'));
  await act(() => el('#close-status').click());
  expect(fetch).toHaveBeenCalledWith(
    '/api/history/more',
    expect.objectContaining({ body: JSON.stringify({ since: '2026-03-08' }) }),
  );
  expect(el('.date-coverage').textContent).toContain('Retry');
  data.board = { ...data.board, revision: 3 };
  await render();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('renders only the changed card and reuses unchanged Markdown on board updates', async () => {
  data.realCards = true;
  data.board = snapshot();
  const renders = vi.spyOn(cardMotion, 'useTaskTextMotion');
  const parses = vi.mocked(markdown);
  await render();
  expect(renders).toHaveBeenCalled();
  expect(parses).toHaveBeenCalled();
  renders.mockClear();
  parses.mockClear();

  const [first, second] = data.board.tasks;
  data.board = {
    ...data.board,
    revision: 2,
    serverNow: Date.now() + 10,
    tasks: [{ ...first, note: 'New **note**' }, second],
  };
  await render();
  expect(el('.task-card .task-note strong').textContent).toBe('note');
  expect(renders).toHaveBeenCalledTimes(1);
  expect(parses).toHaveBeenCalledTimes(1);
  expect(parses.mock.calls[0][0].children).toBe('New **note**');
});

it.each(['aurora', 'edge'])(
  'carries the %s transition across status groups and cancels stale exits',
  async (mode) => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    try {
      data.realCards = true;
      preferenceStorage.setItem('jab-runtime-indicator', mode);
      const board = snapshot();
      const [task] = board.tasks;
      const show = async (startedAt: number | null, title = task.title) => {
        data.board = {
          ...board,
          tasks: [
            {
              ...task,
              title,
              codexStatus: startedAt ? 'Codex running' : 'Last turn completed',
              turn: startedAt ? { id: String(startedAt), startedAt } : null,
            },
          ],
        };
        await render();
      };
      const runtime = () => el('.task-card .task-runtime');
      const start = Date.now() - 300_000;
      await show(start);
      expect(runtime().dataset.runtimeMotion).toBeUndefined();
      await show(null);
      expect(el('.status-group-header').textContent).toContain('Completed');
      expect(el('.task-card [data-running-start]')).toBeNull();
      expect(runtime().dataset.runtimeStart).toBe(String(start));
      expect(runtime().dataset.runtimeMotion).toBe('exit');

      await act(() => vi.advanceTimersByTimeAsync(200));
      const restart = Date.now();
      await show(restart);
      const layer = runtime();
      expect(layer.dataset.runtimeMotion).toBe('enter');
      expect(layer.dataset.runtimeStart).toBe(String(restart));
      await show(restart, 'Updated title');
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(runtime()).toBe(layer);
      expect(layer.dataset.runtimeMotion).toBeUndefined();

      await show(null);
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(runtime()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

it('keeps task grouping stable during editing and applies live changes after editing ends', async () => {
  data.board = snapshot();
  await render();
  const original = el('[data-task-id="first"]');
  await act(() => el('[data-task-id="first"] .edit').click());
  data.board = {
    ...data.board,
    tasks: data.board.tasks.map((task) =>
      task.id === 'first'
        ? { ...task, codexStatus: 'Last turn completed' }
        : task,
    ),
  };
  await render();
  expect(el('[data-task-id="first"]')).toBe(original);
  expect(original.closest('.status-group')?.textContent).toContain('Running');
  await act(() => el('[data-task-id="first"] .cancel').click());
  expect(
    el('[data-task-id="first"]').closest('.status-group')?.textContent,
  ).toContain('Completed');
});
it('does not open project search over an existing dialog and toggles it with Cmd+K', async () => {
  data.board = snapshot();
  await render();
  await act(() => el('#settings').click());
  const command = () =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'k',
        metaKey: true,
      }),
    );
  await act(command);
  expect(el<HTMLDialogElement>('#project-finder').open).toBe(false);
  await act(() => el('#test-close-settings').click());
  await act(command);
  expect(el<HTMLDialogElement>('#project-finder').open).toBe(true);
  await act(command);
  expect(el<HTMLDialogElement>('#project-finder').open).toBe(false);
});
it('distinguishes filter counts and clears every filter from the empty state', async () => {
  const board = snapshot();
  const entries = boardEntries(board) as TaskEntry[];
  const filters = {
    project: '/workspace/demo-project',
    instance: '',
    today: true,
    search: '',
    attention: false,
    statuses: ['running'],
    sort: 'status' as const,
  };
  const result = boardView(entries, filters);
  expect(result.visible).toHaveLength(1);
  expect(result.statusEntries).toHaveLength(1);
  expect(result.sidebar).toHaveLength(1);
  preferenceStorage.setItem('jab-status-filter', '[]');
  data.board = board;
  await render();
  expect(el('#status-no-results').hidden).toBe(false);
  await act(() => el('#clear-task-filters').click());
  expect(el<HTMLInputElement>('#today-only').checked).toBe(false);
  expect(el('#task-total').textContent).toMatch(/^2 tasks/);
  expect(document.activeElement).toBe(el('#search'));
});

it('keeps the active attention filter available when search hides every match', async () => {
  data.board = snapshot();
  await render();
  const attention = el('#attention-filter');
  await act(() => attention.click());
  const search = el<HTMLInputElement>('#search');
  await act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(search, 'navigation');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(el('#task-total').textContent).toMatch(/^0 tasks/);
  expect(attention.hidden).toBe(false);
  await act(() => attention.click());
  expect(el('#task-total').textContent).toMatch(/^1 task/);
  expect(attention.hidden).toBe(true);
});

it('plays one sweep per board update that moves existing tasks between lanes', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const first = snapshot();
  data.board = first;
  await render();
  data.board = structuredClone(first);
  await render();
  expect(play).not.toHaveBeenCalled();

  for (const flags of [
    { later: true },
    { later: false, manualDone: true },
    { later: false, manualDone: false },
  ]) {
    data.board = {
      ...first,
      tasks: first.tasks.map((task) => ({ ...task, ...flags })),
    };
    await render();
  }
  expect(play).toHaveBeenCalledTimes(3);
});

it('keeps lane changes silent when sound is disabled', async () => {
  preferenceStorage.setItem('jab-sound', 'false');
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const first = snapshot();
  data.board = first;
  await render();
  data.board = {
    ...first,
    tasks: first.tasks.map((task) => ({ ...task, later: true })),
  };
  await render();
  expect(play).not.toHaveBeenCalled();
});

it('shows automatic resolution Undo even when playback is blocked', async () => {
  const play = vi
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockRejectedValue(new DOMException('Playback blocked', 'NotAllowedError'));
  const first = snapshot();
  first.tasks[0].autoResolve = {
    state: 'pending',
    turnId: 'turn-example',
    deadline: Date.now() + 30000,
  };
  data.board = first;
  await render();
  data.board = {
    ...first,
    tasks: first.tasks.map((task, index) =>
      index
        ? task
        : { ...task, autoResolve: { ...task.autoResolve!, state: 'resolved' } },
    ),
  };
  await render();
  expect(play).toHaveBeenCalledOnce();
  expect(el('#toast').hidden).toBe(false);
  expect(el('#toast-text').textContent).toBe(
    'Quick task automatically moved to Resolved.',
  );
  expect(el('#toast-action').hidden).toBe(false);
});

it('respects intentional child focus when a previously focused menu item becomes hidden', async () => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    function (this: HTMLElement) {
      return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
    },
  );
  function Menu({ closed }: { closed: boolean }) {
    const trigger = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
      if (closed) trigger.current?.focus();
    }, [closed]);
    return (
      <section id="lane-open">
        <button className="column-toggle">Open</button>
        <button id="preserved-trigger" ref={trigger}>
          More actions
        </button>
        <button
          id="previous-item"
          hidden={closed}
          data-task-focus-key="chat:first"
          data-task-focus-role="more"
          data-more-action="details"
        >
          Open details
        </button>
      </section>
    );
  }
  const entries = boardEntries(snapshot()) as TaskEntry[];
  await act(() =>
    root.render(
      <TaskFocusBoundary entries={entries}>
        <Menu closed={false} />
      </TaskFocusBoundary>,
    ),
  );
  el('#previous-item').focus();
  await act(() =>
    root.render(
      <TaskFocusBoundary entries={entries}>
        <Menu closed />
      </TaskFocusBoundary>,
    ),
  );
  expect(document.activeElement).toBe(el('#preserved-trigger'));
});

it('restores lane focus when a shared layout hides a control while its inert motion copy remains', async () => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    function (this: HTMLElement) {
      return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
    },
  );
  const entries = boardEntries(snapshot()) as TaskEntry[];
  const content = (collapsed: boolean) => (
    <TaskFocusBoundary entries={entries}>
      <section id="lane-open">
        <button className="column-toggle">Open</button>
        <div hidden={collapsed}>
          <button
            id="live-drag-handle"
            data-task-focus-key="chat:first"
            data-task-focus-role="drag"
          >
            Move task
          </button>
        </div>
      </section>
    </TaskFocusBoundary>
  );
  await act(() => root.render(content(false)));
  const ghost = document.createElement('li');
  ghost.className = 'card-motion-ghost';
  ghost.setAttribute('inert', '');
  ghost.setAttribute('aria-hidden', 'true');
  const copy = el('#live-drag-handle').cloneNode(true) as HTMLButtonElement;
  copy.removeAttribute('id');
  ghost.append(copy);
  document.body.append(ghost);
  const copiedFocus = vi.spyOn(copy, 'focus');
  try {
    el('#live-drag-handle').focus();
    await act(() => root.render(content(true)));
    expect(document.activeElement).toBe(el('#lane-open .column-toggle'));
    expect(copiedFocus).not.toHaveBeenCalled();
  } finally {
    ghost.remove();
  }
});

vi.mock('../../public/preferences.js', async () => ({
  preferenceStorage: (await import('./test/preference-storage.ts'))
    .testPreferenceStorage,
}));

it('retains a bootstrap preference error after mount and clears it on a successful retry', async () => {
  reportPreferenceStatus(
    new Error('Offline'),
    'Could not persist board preferences: Offline. Reload the page or change a preference to retry.',
  );
  await render();
  expect(el('#action-error').hidden).toBe(false);
  expect(el('#action-error').textContent).toContain(
    'Could not persist board preferences: Offline.',
  );
  await act(() => reportPreferenceStatus(null, ''));
  expect(el('#action-error').hidden).toBe(true);
});

it('opens briefing setup without generating or reading any reports until an instance is selected', async () => {
  data.board = snapshot();
  await render();
  await act(() => el('[aria-label="Daily briefing"]').click());
  expect(el('.brief-summary').textContent).toContain(
    'Set up your daily briefing',
  );
  expect(container.querySelector('.brief-tools button')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  await act(() => el('.briefing footer button').click());
  expect(el<HTMLDialogElement>('#settings-dialog').open).toBe(true);
  await act(() => el('#test-close-settings').click());
  await act(() => el('[aria-label="Task board"]').click());
  expect(el('.main').hidden).toBe(false);
});

it('limits briefing requests to the selected project, preserves prior reports on generation errors, and drops history on a scope change', async () => {
  data.board = {
    ...snapshot(),
    briefing: { instanceId: 'demo', chats: false, notes: false, other: false },
  };
  const today = '2026-03-10';
  const report = {
    date: today,
    instance: 'Demo',
    generatedAt: Date.now(),
    heading: 'Pending review',
    lead: 'One task needs attention.',
    warning: 'Sync incomplete',
    done: [],
    open: [],
    next: [],
  };
  const calls = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        today,
        reports: [
          report,
          {
            ...report,
            generatedAt: report.generatedAt - 86400000,
            date: '2026-03-09',
            heading: 'Earlier report',
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: 'Generation failed' }, { status: 500 }),
    )
    .mockResolvedValueOnce(Response.json({ today, reports: [] }));
  vi.stubGlobal('fetch', calls);
  await render();
  await act(() => el('[data-project="/workspace/demo-project"]').click());
  await act(() => el('[aria-label="Daily briefing"]').click());
  const settle = async (expected: string) => {
    await act(async () => {
      // Flush the query observer's scheduled notification.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(el('.briefing').textContent).toContain(expected);
  };
  await settle('Pending review');
  expect(calls).toHaveBeenCalledTimes(1);
  expect(calls.mock.calls[0][0]).toBe('/api/briefing/history');
  await act(() => el('[aria-label="Previous briefing"]').click());
  expect(el('.briefing').textContent).toContain('Earlier report');
  expect(
    container.querySelector('[aria-label="Regenerate briefing"]'),
  ).toBeNull();
  await act(() => el('[aria-label="Next briefing"]').click());
  const dialog = el<HTMLDialogElement>('.briefing dialog');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  await act(() => el('.brief-tools .primary').click());
  await act(() => el('.briefing dialog .primary').click());
  await settle('Generation failed');
  expect(el('.brief-summary').textContent).toContain('Pending review');
  expect(calls.mock.calls[1][0]).toBe('/api/briefing/generate');
  expect(JSON.parse(calls.mock.calls[0][1].body)).toEqual({
    project: '/workspace/demo-project',
  });
  expect(JSON.parse(calls.mock.calls[1][1].body)).toEqual({
    project: '/workspace/demo-project',
    range: 'yesterdayToNow',
    earlier: true,
  });
  await act(() => el('[data-project="/workspace/other-project"]').click());
  await settle('Ready for today');
  expect(el('.briefing').textContent).not.toContain('Pending review');
  expect(JSON.parse(calls.mock.calls[2][1].body)).toEqual({
    project: '/workspace/other-project',
  });
});

it('filters both views by chat origin and clears the filter when generated chats are hidden', async () => {
  const board = snapshot();
  board.autoResolve.showGenerated = true;
  board.tasks[1].codexGenerated = true;
  data.board = board;
  await render();
  await act(() => el('#status-trigger').click());
  const choose = (label: string) =>
    act(() => el('.origin-option[aria-label="' + label + '"]').click());
  await choose('Codex-generated');
  expect(el('#status-result-count').textContent).toBe('1 task shown');
  expect(el('[data-task-id="first"]')).toBeNull();
  expect(el('[data-task-id="second"]')).toBeTruthy();
  await choose('Your chats');
  expect(el('[data-task-id="second"]')).toBeNull();
  expect(el('[data-task-id="first"]')).toBeTruthy();
  await act(() => el('#reset-all-filters').click());
  expect(el('#status-result-count').textContent).toBe('2 tasks shown');
  await choose('Codex-generated');
  await act(() => el('#list-view-button').click());
  expect(el('.list-entry').textContent).toBe('Review settings');
  data.board = {
    ...board,
    autoResolve: { ...board.autoResolve, showGenerated: false },
    tasks: [board.tasks[0]],
  };
  await render();
  expect(el('.origin-option')).toBeNull();
  expect(el('.list-entry').textContent).toBe('Review navigation');
});

it('finds an untitled draft through its repository folder and preview', async () => {
  const board = snapshot();
  const task = board.tasks[0];
  task.repository = 'sample/project';
  task.projectFolder = '/workspace/project';
  board.drafts = [
    {
      id: 'draft',
      title: '',
      preview: 'Search keyboard shortcuts…',
      note: '',
      cwd: task.projectFolder,
      instanceId: task.instanceId,
      status: 'draft',
    },
  ];
  data.board = board;
  await render();
  await act(() => el('[data-project="sample/project"]').click());
  expect(el('#todo-count').textContent).toBe('1');
  expect(el('#lane-todo').textContent).toContain('Search keyboard shortcuts…');
});

it('keeps Todo destinations live while an inline task editor is open', async () => {
  const draft = {
    id: 'draft',
    title: 'Review',
    note: '',
    cwd: '/workspace/old',
    instanceId: 'demo',
    status: 'draft' as const,
  };
  data.board = { ...snapshot(), drafts: [draft] };
  await render();
  await act(() => el('[data-task-id="first"] .edit').click());
  data.board = { ...data.board, drafts: [{ ...draft, cwd: '/workspace/new' }] };
  await render();
  expect(el('#lane-todo .card-open').title).toContain('/workspace/new');
  expect(el('[data-task-id="first"] .cancel')).toBeTruthy();
});

it('does not announce a promotion when a review copy is removed', async () => {
  data.board = {
    ...snapshot(),
    drafts: [
      {
        id: 'first',
        title: 'Review',
        note: '',
        cwd: '/workspace/demo-project',
        instanceId: 'demo',
        status: 'review',
      },
    ],
  };
  await render();
  expect(el('#todo-count').textContent).toBe('1');
  data.board = { ...data.board, drafts: [] };
  await render();
  expect(el('#todo-count').textContent).toBe('0');
  expect(container.textContent).not.toContain('Todo moved to Open.');
});

it('unmounts the Todo editor when switching to List', async () => {
  data.board = snapshot();
  await render();
  expect(el('.todo-dialog')).toBeTruthy();
  await act(() => el('#list-view-button').click());
  expect(el('.todo-dialog')).toBeNull();
});

it('announces a linked Todo once its task can render after editing', async () => {
  const board = snapshot();
  data.board = {
    ...board,
    tasks: [board.tasks[0]],
    drafts: [
      {
        id: 'second',
        title: 'Review',
        note: '',
        cwd: '/workspace/other-project',
        instanceId: 'demo',
        status: 'queued',
      },
    ],
  };
  await render();
  await act(() => el('[data-task-id="first"] .edit').click());
  data.board = board;
  await render();
  expect(el('#toast-text').textContent).not.toContain('Todo moved to Open.');
  await act(() => el('[data-task-id="first"] .cancel').click());
  expect(el('#toast-text').textContent).toContain('Todo moved to Open.');
});

it('keeps Graph usable without links and scopes the linked filter to Graph', async () => {
  const board = snapshot();
  data.board = board;
  await render();
  await act(() => el('#graph-view-button').click());
  expect(el('.task-graph')).toBeTruthy();
  expect(container.querySelector('.linked-chip')).toBeNull();
  expect(el('#task-total').textContent).toMatch(/^2 tasks/);
  data.board = {
    ...board,
    tasks: [
      board.tasks[0],
      { ...board.tasks[1], createdByTaskId: 'first' },
      { ...board.tasks[0], id: 'independent', later: true },
    ],
  };
  await render();
  expect(container.querySelectorAll('.node[data-id="second"]')).toHaveLength(1);
  expect(
    el('.node[data-id="second"] .other-project').getAttribute('title'),
  ).toBe('Created by Review navigation');
  expect(el('#task-total').textContent).toMatch(/^3 tasks/);
  expect(container.querySelectorAll('.root-card')).toHaveLength(2);
  const linked = [...container.querySelectorAll('label')].find(
    (label) => label.textContent === 'Only linked tasks',
  )!;
  await act(() => linked.click());
  expect(el('#task-total').textContent).toMatch(/^2 tasks/);
  await act(() => el('.linked-chip').click());
  expect(el('#task-total').textContent).toMatch(/^3 tasks/);
  await act(() => el('#status-trigger').click());
  const openOnly = [...container.querySelectorAll('label')].find(
    (label) => label.textContent === 'Open column only',
  )!;
  await act(() => openOnly.click());
  expect(el('#task-total').textContent).toMatch(/^2 tasks/);
  await act(() => el('#close-status').click());
  await act(() => el('#list-view-button').click());
  expect(el<HTMLInputElement>('#today-only').checked).toBe(true);
  expect(container.querySelectorAll('.list-entry')).toHaveLength(3);
});

it('launches shared projects only in the chosen Codex instance', async () => {
  const board = snapshot();
  board.instances = ['Personal', 'Business'].map((name) => ({
    id: name.toLowerCase(),
    name,
    enabled: true,
    custom: false,
  }));
  const [project] = board.tasks;
  board.tasks = board.instances.map(({ id }) => ({
    ...project,
    id,
    instanceId: id,
    projectOpenUrl: `jab://${id}/new`,
  }));
  data.board = board;
  await render();
  const sidebar = '#project-nav .project-codex-link';
  const lane = '#lane-open .group-header .project-codex-link';
  for (const selector of [sidebar, lane]) {
    expect(container.querySelectorAll(selector)).toHaveLength(2);
    for (const name of ['Personal', 'Business']) {
      expect(el(`${selector}[aria-label*="${name}"]`).dataset.projectOpen).toBe(
        `jab://${name.toLowerCase()}/new`,
      );
    }
  }

  const filter = el<HTMLSelectElement>('#instance-filter');
  await act(() => {
    filter.value = 'personal';
    filter.dispatchEvent(new Event('change', { bubbles: true }));
  });
  for (const selector of [lane, sidebar]) {
    expect(container.querySelectorAll(selector)).toHaveLength(1);
    await act(async () => el(selector).click());
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/open-codex',
      expect.objectContaining({
        body: JSON.stringify({ url: 'jab://personal/new' }),
      }),
    );
  }
  expect(fetch).toHaveBeenCalledTimes(2);

  data.board = {
    ...board,
    tasks: board.tasks.map((task) =>
      task.instanceId === 'personal' ? { ...task, projectOpenUrl: null } : task,
    ),
  };
  await render();
  expect(el('#project-nav .project-select')).toBeTruthy();
  expect(el(sidebar)).toBeNull();
});

it('shows legacy tasks without inventing a profile for missing IDs', async () => {
  const board = snapshot();
  // Upgraded task payloads can lack the indexed profile ID.
  Reflect.deleteProperty(board.tasks[0], 'instanceId');
  board.tasks[1].instanceId = 'removed';
  data.board = board;
  await render();
  expect(el('[data-task-id="first"]').textContent).toContain(
    'Review navigation',
  );
  const filter = el<HTMLSelectElement>('#instance-filter');
  expect(Array.from(filter.options, (option) => option.value)).toEqual([
    '',
    'demo',
    'removed',
  ]);
});

it('scopes shared sidebar launches and initial Todo choices to the selected source', async () => {
  const board = snapshot();
  const [local] = board.instances;
  const [task] = board.tasks;
  board.instances.push(
    { ...local, id: 'team', harness: 'claude' },
    { ...local, id: 'linux', distro: 'Debian', environmentId: 'wsl:Debian' },
  );
  board.tasks = [
    { ...task, projectOpenUrl: 'codex://project/local' },
    { ...task, id: 'monitored', harness: 'claude', instanceId: 'team' },
  ];
  data.board = board;
  await render();
  async function select(id: string, value: string) {
    const input = el<HTMLSelectElement>(id);
    await act(() => {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  expect(el('#project-nav .project-codex-link')).toBeTruthy();
  await select('#harness-filter', 'claude');
  expect(el('#project-nav .project-codex-link')).toBeNull();
  expect(el('.new-draft')).toBeNull();
  await select('#harness-filter', 'codex');
  await select('#environment-filter', 'wsl:Debian');
  expect(el('#project-nav .project-codex-link')).toBeNull();
  vi.mocked(fetch).mockImplementation(async () => Response.json([]));
  const dialog = el<HTMLDialogElement>('.todo-dialog');
  dialog.showModal = () => {
    dialog.open = true;
  };
  await act(() => el('.new-draft').click());
  expect(el<HTMLSelectElement>('[aria-label="Codex instance"]').value).toBe(
    'linux',
  );
});
