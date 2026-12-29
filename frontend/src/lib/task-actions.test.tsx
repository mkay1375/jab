import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boardEntries } from '../../../public/board-model.js';
import {
  useTaskActions,
  type Notify,
  type TaskActions,
} from './task-actions.ts';
import type { BoardSnapshot, Lane, Task } from './types.ts';

let container: HTMLDivElement;
let root: Root;
let controller: TaskActions;
let backend: BoardSnapshot;
let calls: { path: string; body: Record<string, unknown> }[];
let notify: ReturnType<typeof vi.fn<Notify>>;
let failPath: string | null;
let hold: Promise<void> | null;
function initial(lane: Lane = 'open'): BoardSnapshot {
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
    instances: [],
    pollSeconds: 60,
    autoResolve: {
      enabled: false,
      resolvePulls: true,
      delaySeconds: 30,
      shortTaskSeconds: 120,
      maxUserMessages: 3,
    },
    tasks: [
      {
        id: 'sample',
        instanceId: 'demo',
        title: 'Sample task',
        later: lane === 'later',
        manualDone: lane === 'resolved',
      },
    ],
  };
}
async function mount(snapshot = initial()) {
  backend = structuredClone(snapshot);
  function Harness() {
    const [board, setBoard] = useState(snapshot);
    controller = useTaskActions({
      board,
      applyBoard: setBoard,
      load: async () => {},
      notify,
    });
    return null;
  }
  await act(() =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { mutations: { retry: false } } })
        }
      >
        <Harness />
      </QueryClientProvider>,
    ),
  );
}
const laneOf = (task: Task) => boardEntries({ tasks: [task] })[0].lane as Lane;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  calls = [];
  notify = vi.fn<Notify>();
  failPath = null;
  hold = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<
        string,
        unknown
      >;
      calls.push({ path, body });
      if (hold) await hold;
      if (path === failPath)
        return new Response(JSON.stringify({ error: 'Save failed' }), {
          status: 503,
        });
      const id = path.split('/')[3];
      const task = backend.tasks.find((task) => task.id === id);
      if (task && path.endsWith('/done')) {
        task.manualDone = body.done === true;
        task.later = false;
        task.columnId = null;
        if (!task.manualDone) task.reopened = true;
      }
      if (task && path.endsWith('/later')) {
        task.later = body.later === true;
        task.columnId =
          typeof body.columnId === 'string' ? body.columnId : null;
        task.manualDone = false;
      }
      const tasks = backend.tasks.filter(
        (task) =>
          !task.manualDone || (task.updatedAt ?? 0) >= backend.historySince,
      );
      return Response.json({ ...backend, tasks });
    }),
  );
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
for (const source of ['open', 'later', 'resolved'] as const) {
  for (const target of (['open', 'later', 'resolved'] as const).filter(
    (lane) => lane !== source,
  )) {
    it(
      'saves ' + source + ' → ' + target + ' once and Undo restores ' + source,
      async () => {
        const snapshot = initial(source);
        await mount(snapshot);
        await act(() => controller.moveTask(snapshot.tasks[0], target));
        expect(laneOf(backend.tasks[0])).toBe(target);
        expect(calls).toHaveLength(1);
        const undo = notify.mock.calls.at(-1)?.[1];
        expect(undo).toBeTypeOf('function');
        await act(async () => {
          undo?.();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(laneOf(backend.tasks[0])).toBe(source);
        expect(calls).toHaveLength(2);
        expect(controller.pending.size).toBe(0);
      },
    );
  }
}
it.each(['open', 'later', 'custom-review'])(
  'restores %s when resolving an older chat removes it from the snapshot',
  async (source) => {
    const snapshot = initial(source);
    snapshot.columns = [
      { id: 'custom-review', name: 'In review', color: 'Amber' },
    ];
    snapshot.historySince = new Date().setHours(0, 0, 0, 0) / 1000;
    const task = snapshot.tasks[0];
    task.updatedAt = snapshot.historySince - 1;
    if (source === 'custom-review') {
      task.later = true;
      task.columnId = source;
    }
    await mount(snapshot);
    await act(() => controller.moveTask(task, 'resolved'));
    expect(backend.tasks[0].manualDone).toBe(true);
    await act(() => controller.moveTask(task, 'later'));
    expect(calls).toHaveLength(1);
    await act(async () => {
      notify.mock.calls.at(-1)?.[1]?.();
    });
    expect(calls).toHaveLength(2);
    expect(boardEntries(backend)[0].lane).toBe(source);
  },
);
it('ignores a stale resolve Undo after another move', async () => {
  const snapshot = initial();
  const task = snapshot.tasks[0];
  await mount(snapshot);
  await act(() => controller.moveTask(task, 'resolved'));
  const undo = notify.mock.calls.at(-1)?.[1];
  await act(() => controller.moveTask(task, 'later'));
  await act(async () => {
    undo?.();
  });
  expect(calls).toHaveLength(2);
  expect(laneOf(backend.tasks[0])).toBe('later');
});
it('retains the original lane on failure, reports an error, and permits retry', async () => {
  const snapshot = initial('resolved');
  await mount(snapshot);
  failPath = '/api/tasks/sample/later';
  await act(() => controller.moveTask(snapshot.tasks[0], 'later'));
  expect(laneOf(backend.tasks[0])).toBe('resolved');
  expect(controller.error).toBe('Save failed');
  expect(controller.moveErrors.get('sample')?.lane).toBe('later');
  expect(controller.pending.size).toBe(0);
  failPath = null;
  await act(() => controller.moveTask(snapshot.tasks[0], 'later'));
  expect(laneOf(backend.tasks[0])).toBe('later');
  expect(controller.moveErrors.size).toBe(0);
});
it('ignores same-lane drops and blocks overlapping task moves until the request settles', async () => {
  const snapshot = initial();
  await mount(snapshot);
  await act(() => controller.moveTask(snapshot.tasks[0], 'open'));
  expect(calls).toHaveLength(0);
  let release!: () => void;
  hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let moving!: Promise<void>;
  await act(async () => {
    moving = controller.moveTask(snapshot.tasks[0], 'later');
    await controller.moveTask(snapshot.tasks[0], 'resolved');
    await Promise.resolve();
  });
  expect(calls).toHaveLength(1);
  expect(controller.pending.get('sample')?.lane).toBe('later');
  expect(controller.announcement).toContain(
    'Card actions are temporarily disabled.',
  );
  await act(async () => {
    release();
    await moving;
  });
  expect(controller.pending.size).toBe(0);
});
it('bulk Undo restores originally deferred tasks and excludes failed tasks', async () => {
  const snapshot = initial();
  snapshot.tasks.push({
    id: 'deferred',
    instanceId: 'demo',
    title: 'Deferred task',
    later: true,
  });
  await mount(snapshot);
  await act(() => controller.markColumnDone(snapshot.tasks));
  expect(backend.tasks.every((task) => laneOf(task) === 'resolved')).toBe(true);
  const undo = notify.mock.calls.at(-1)?.[1];
  await act(async () => {
    undo?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(backend.tasks.map(laneOf)).toEqual(['open', 'later']);
  expect(calls.filter((call) => call.path.endsWith('/later'))).toEqual([
    { path: '/api/tasks/deferred/later', body: { later: true } },
  ]);
  failPath = '/api/tasks/deferred/done';
  await act(() => controller.markColumnDone(snapshot.tasks));
  expect(controller.moveErrors.has('deferred')).toBe(true);
  expect(notify.mock.calls.at(-1)?.[0]).toBe('1 task marked as done.');
  const failedUndo = notify.mock.calls.at(-1)?.[1];
  const before = calls.length;
  await act(async () => {
    failedUndo?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(calls.slice(before)).toEqual([
    { path: '/api/tasks/sample/done', body: { done: false } },
  ]);
});

it('uses the lane fallback instead of an inert motion copy after a moved card leaves the current view', async () => {
  const snapshot = initial();
  await mount(snapshot);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  const lane = document.createElement('section');
  lane.id = 'lane-later';
  lane.innerHTML = '<button class="column-toggle">On Hold</button>';
  const ghost = document.createElement('li');
  ghost.className = 'task-card card-motion-ghost';
  ghost.dataset.highlightKey = 'chat:sample';
  ghost.setAttribute('inert', '');
  ghost.innerHTML = '<button class="card-drag-handle">Move task</button>';
  document.body.append(lane, ghost);
  const copiedFocus = vi.spyOn(ghost.querySelector('button')!, 'focus');
  try {
    await act(() => controller.moveTask(snapshot.tasks[0], 'later', 'drag'));
    await act(() => frames.splice(0).forEach((callback) => callback(0)));
    expect(document.activeElement).toBe(lane.querySelector('button'));
    expect(copiedFocus).not.toHaveBeenCalled();
  } finally {
    lane.remove();
    ghost.remove();
  }
});

it('moves to a custom column, then restores it in a single request on bulk undo', async () => {
  const board = initial();
  board.columns = [{ id: 'custom-review', name: 'In review', color: 'Amber' }];
  await mount(board);
  await act(() => controller.moveTask(board.tasks[0], 'custom-review'));
  const saved = {
    path: '/api/tasks/sample/later',
    body: { later: true, columnId: 'custom-review' },
  };
  expect(calls).toEqual([saved]);
  expect(notify.mock.calls.at(-1)?.[0]).toBe('Moved to In review.');
  expect(boardEntries(backend)[0].lane).toBe('custom-review');
  await act(() => controller.markColumnDone(structuredClone(backend.tasks)));
  expect(backend.tasks[0].columnId).toBeNull();
  const undo = notify.mock.calls.at(-1)?.[1];
  await act(async () => {
    undo?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(calls.slice(2)).toEqual([saved]);
  expect(boardEntries(backend)[0].lane).toBe('custom-review');
});
