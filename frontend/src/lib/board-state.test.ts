import { resetTestPreferences } from '../test/preference-storage.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createColumnLayoutController,
  normalizeStatuses,
  readStatusSelection,
} from './board-state.ts';
import type { ColumnLayout } from './types.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
function storage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}

describe('shared column layout', () => {
  it('seeds the layout once and saves column changes without toasts', async () => {
    const local = storage('[]');
    const persist = vi.fn(
      async (columns: string[], widthMode: 'full' | 'limited') => ({
        revision: 1,
        collapsedColumns: columns,
        widthMode,
      }),
    );
    const notify = vi.fn();
    const controller = createColumnLayoutController({
      storage: () => local,
      persist,
      notify,
    });
    controller.receive(undefined);
    controller.receive(null);
    controller.receive(null);
    await controller.whenSaved();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith([], 'full');
    controller.toggle('later');
    expect(controller.getSnapshot().collapsed.has('later')).toBe(true);
    controller.toggle('later');
    expect(controller.getSnapshot().collapsed.size).toBe(0);
    controller.focusOpen();
    controller.expandAll();
    expect(controller.getSnapshot().collapsed.size).toBe(0);
    await controller.whenSaved();
    expect(persist.mock.calls.map(([columns]) => columns)).toEqual([
      [],
      ['later'],
      [],
      ['later', 'resolved'],
      [],
    ]);
    expect(notify).not.toHaveBeenCalled();
  });
  it('orders rapid saves and ignores older acknowledgements and pushes', async () => {
    const first = deferred<ColumnLayout>();
    const requests: string[][] = [];
    const controller = createColumnLayoutController({
      storage: () => storage('[]'),
      persist: async (columns) => {
        requests.push(columns);
        return requests.length === 1
          ? first.promise
          : { revision: 3, collapsedColumns: columns };
      },
    });
    controller.receive({ revision: 1, collapsedColumns: [] });
    controller.toggle('open');
    controller.toggle('later');
    controller.receive({ revision: 2, collapsedColumns: ['open'] });
    expect([...controller.getSnapshot().collapsed]).toEqual(['open', 'later']);
    first.resolve({ revision: 2, collapsedColumns: ['open'] });
    await controller.whenSaved();
    expect(requests).toEqual([['open'], ['open', 'later']]);
    expect([...controller.getSnapshot().collapsed]).toEqual(['open', 'later']);
    controller.receive({ revision: 2, collapsedColumns: [] });
    expect(controller.getSnapshot().collapsed.size).toBe(2);
    controller.receive({
      revision: 4,
      collapsedColumns: [],
      widthMode: 'limited',
    });
    expect(controller.getSnapshot().collapsed.size).toBe(0);
    expect(controller.getSnapshot().widthMode).toBe('limited');
  });
  it('applies a newer remote layout after saves settle and retries after failure', async () => {
    const pending = deferred<ColumnLayout>();
    const notify = vi.fn();
    let fail = false;
    const controller = createColumnLayoutController({
      notify,
      persist: async (columns) => {
        if (fail) throw new Error('Offline');
        return columns.includes('open')
          ? pending.promise
          : { revision: 5, collapsedColumns: columns };
      },
    });
    controller.receive({ revision: 1, collapsedColumns: [] });
    controller.toggle('open');
    controller.receive({
      revision: 4,
      collapsedColumns: ['resolved'],
      widthMode: 'limited',
    });
    pending.resolve({ revision: 2, collapsedColumns: ['open'] });
    await controller.whenSaved();
    expect([...controller.getSnapshot().collapsed]).toEqual(['resolved']);
    fail = true;
    controller.toggleWidth();
    await controller.whenSaved();
    expect(notify.mock.lastCall?.[0]).toContain('Could not save column layout');
    fail = false;
    controller.expandAll();
    await controller.whenSaved();
    expect(controller.getSnapshot().collapsed.size).toBe(0);
  });
  it('restores Todo, filters invalid stored lanes and remains usable without storage', () => {
    const controller = createColumnLayoutController({
      storage: () => storage('["todo","invalid","later"]'),
    });
    expect([...controller.getSnapshot().collapsed]).toEqual(['todo', 'later']);
    controller.focusOpen();
    expect([...controller.getSnapshot().collapsed]).toEqual([
      'later',
      'resolved',
    ]);
    controller.toggle('todo');
    expect(controller.getSnapshot().collapsed.has('todo')).toBe(true);
    const unavailable = createColumnLayoutController({
      storage: () => {
        throw new Error('Disabled');
      },
    });
    expect(() => unavailable.expandAll()).not.toThrow();
  });
});

it('distinguishes all statuses from none and normalizes order and duplicates', () => {
  expect(normalizeStatuses(null)).toBeNull();
  expect(normalizeStatuses([])).toEqual([]);
  expect(normalizeStatuses(['resolved', 'attention', 'attention'])).toEqual([
    'attention',
    'resolved',
  ]);
  expect(
    normalizeStatuses([
      'attention',
      'completed',
      'running',
      'pr',
      'merged',
      'resolved',
      'other',
    ]),
  ).toBeNull();
});

vi.mock('../../../public/preferences.js', async () => ({
  preferenceStorage: (await import('../test/preference-storage.ts'))
    .testPreferenceStorage,
}));

afterEach(() => {
  resetTestPreferences();
  vi.restoreAllMocks();
});

it('imports legacy status selections while preserving an explicit exclusion of Merged', () => {
  const previous = [
    'attention',
    'completed',
    'running',
    'pr',
    'resolved',
    'other',
  ];
  expect(readStatusSelection(previous)).toBeNull();
  expect(readStatusSelection(['resolved'])).toEqual(['merged', 'resolved']);
  expect(readStatusSelection(['running'])).toEqual(['running']);
  expect(readStatusSelection([])).toEqual([]);
  expect(readStatusSelection({ version: 2, statuses: previous })).toEqual(
    previous,
  );
  expect(readStatusSelection({ version: 2, statuses: null })).toBeNull();
});
