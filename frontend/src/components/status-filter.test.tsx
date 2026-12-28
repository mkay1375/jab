import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { entryStatusKey } from '../../../public/board-model.js';
import {
  StatusFilter,
  StatusFilterChips,
  StatusNoResults,
} from './status-filter.tsx';
import { useDateFilter } from '../lib/date-filter.ts';
import { TagContext, useTags } from '../lib/task-tags.ts';
import type { TaskEntry } from '../lib/types.ts';

let root: Root;
let container: HTMLDivElement;
const clear = vi.fn();
const entries: TaskEntry[] = [
  {
    kind: 'chat',
    lane: 'open',
    task: { id: 'waiting', instanceId: 'demo', title: 'Review input' },
    status: {
      kind: 'warning',
      label: 'Waiting for input',
      icon: 'clock',
      attention: true,
    },
  },
  {
    kind: 'chat',
    lane: 'open',
    task: { id: 'running', instanceId: 'demo', title: 'Build shortcuts' },
    status: { kind: 'progress', label: 'Codex running', icon: 'clock' },
  },
  {
    kind: 'chat',
    lane: 'resolved',
    task: { id: 'resolved', instanceId: 'demo', title: 'Save settings' },
    status: { kind: 'complete', label: 'Marked resolved', icon: 'check' },
  },
];
function Harness({
  initial = null,
  snapshot = entries,
  tagEntries = snapshot,
}: {
  initial?: string[] | null;
  snapshot?: TaskEntry[];
  tagEntries?: TaskEntry[];
}) {
  const dates = useDateFilter(
    0,
    { historySince: 0 },
    {
      load: async () => {},
      busy: false,
    },
  );
  const [statuses, setStatuses] = useState(initial);
  const [today, setToday] = useState(false);
  const [instance, setInstance] = useState('');
  const visibleCount = snapshot.filter(
    (entry) => statuses === null || statuses.includes(entryStatusKey(entry)),
  ).length;
  return (
    <>
      <StatusFilter
        dates={dates}
        dateEntries={snapshot}
        tagEntries={tagEntries}
        entries={snapshot}
        visibleCount={visibleCount}
        statuses={statuses}
        onChange={setStatuses}
        instances={[
          { id: 'demo', name: 'Demo desktop', enabled: true, custom: false },
        ]}
        instance={instance}
        onInstanceChange={setInstance}
        showOrphans={false}
        onOrphansChange={() => {}}
        today={today}
        onTodayChange={setToday}
        onReset={() => {
          setStatuses(null);
          setToday(false);
          setInstance('');
        }}
      />
      <StatusFilterChips
        dates={dates}
        statuses={statuses}
        visibleCount={visibleCount}
        onChange={setStatuses}
        onReset={() => setStatuses(null)}
      />
      <StatusNoResults
        statuses={statuses}
        onReset={() => setStatuses(null)}
        onClearFilters={clear}
        hidden={statuses === null || visibleCount > 0}
      />
      <button id="outside">Outside control</button>
    </>
  );
}
const el = <T extends HTMLElement>(id: string) =>
  container.querySelector<T>(`#${id}`)!;
const click = (id: string) => act(() => el(id).click());
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  clear.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('distinguishes no statuses from all and keeps category counts independent of the selection', async () => {
  await act(() => root.render(<Harness />));
  await click('status-trigger');
  expect(document.activeElement?.id).toBe('today-only');
  await click('all-statuses');
  expect(el('status-no-results').hidden).toBe(false);
  expect(el('status-empty-description').textContent).toBe(
    'Choose at least one status, or show all statuses.',
  );
  expect(el('status-result-count').textContent).toBe('0 tasks shown');
  await click('status-running');
  expect(el('status-result-count').textContent).toBe('1 task shown');
  expect(el('status-count-attention').textContent).toBe('1');
  expect(el('all-status-count').textContent).toBe('3');
  expect(el<HTMLInputElement>('all-statuses').indeterminate).toBe(true);
  expect(el('status-no-results').hidden).toBe(true);
  expect(el('status-trigger').getAttribute('aria-label')).toBe(
    'Filters, 1 active',
  );
});

it('moves focus to the remaining chip and then Reset when statuses are removed', async () => {
  await act(() => root.render(<Harness initial={['attention', 'running']} />));
  await act(() =>
    container
      .querySelector<HTMLButtonElement>('[data-remove-status="attention"]')!
      .click(),
  );
  expect(document.activeElement?.getAttribute('data-remove-status')).toBe(
    'running',
  );
  await act(() =>
    container
      .querySelector<HTMLButtonElement>('[data-remove-status="running"]')!
      .click(),
  );
  expect(document.activeElement?.id).toBe('reset-statuses');
  expect(el('status-chips').textContent).toBe('No statuses selected');
  await click('reset-statuses');
  expect(el('active-status-filters').hidden).toBe(true);
  expect(document.activeElement?.id).toBe('status-trigger');
  expect(el<HTMLInputElement>('all-statuses').checked).toBe(true);
});

it('closes on Escape or Done with focus returned and closes outside without stealing focus', async () => {
  await act(() => root.render(<Harness />));
  await click('status-trigger');
  await act(() =>
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(el('status-panel').hidden).toBe(true);
  expect(document.activeElement?.id).toBe('status-trigger');
  await click('status-trigger');
  await click('done-status');
  expect(el('status-panel').hidden).toBe(true);
  expect(document.activeElement?.id).toBe('status-trigger');
  await click('status-trigger');
  await act(() => el('outside').focus());
  expect(el('status-panel').hidden).toBe(true);
  expect(document.activeElement?.id).toBe('outside');
  await click('status-trigger');
  await act(() =>
    el('outside').dispatchEvent(new Event('pointerdown', { bubbles: true })),
  );
  expect(el('status-panel').hidden).toBe(true);
});

it('updates snapshot counts while preserving the open popup and focused option', async () => {
  await act(() => root.render(<Harness initial={['running']} />));
  await click('status-trigger');
  const running = el('status-running');
  await act(() => running.focus());
  const next = [
    ...entries,
    { ...entries[1], task: { ...entries[1].task, id: 'another-running' } },
  ];
  await act(() =>
    root.render(<Harness initial={['running']} snapshot={next} />),
  );
  expect(el('status-panel').hidden).toBe(false);
  expect(el('status-running')).toBe(running);
  expect(document.activeElement).toBe(running);
  expect(el('status-count-running').textContent).toBe('2');
  expect(el('status-result-count').textContent).toBe('2 tasks shown');
});

it('keeps the popup inside the viewport and moves it above the trigger when space is limited', async () => {
  await act(() => root.render(<Harness />));
  vi.spyOn(el('status-panel'), 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 600,
    left: 0,
    right: 800,
    top: 600,
    bottom: 900,
    width: 324,
    height: 300,
    toJSON: () => ({}),
  });
  vi.spyOn(el('status-trigger'), 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 600,
    left: 0,
    right: 100,
    top: 600,
    bottom: 640,
    width: 100,
    height: 40,
    toJSON: () => ({}),
  });
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(700);
  await click('status-trigger');
  expect(el('status-panel').style.left).toBe('-16px');
  expect(el('status-panel').style.top).toBe('auto');
  expect(el('status-panel').style.bottom).toBe('44px');
});

it('exposes both empty-state recovery actions', async () => {
  await act(() => root.render(<Harness initial={[]} />));
  await click('clear-task-filters');
  expect(clear).toHaveBeenCalledOnce();
  await click('empty-reset-statuses');
  expect(el('status-no-results').hidden).toBe(true);
  expect(document.activeElement?.id).toBe('status-trigger');
});

it('counts each filter group once and resets status, instance, and today together', async () => {
  await act(() => root.render(<Harness initial={['attention', 'running']} />));
  await click('status-trigger');
  await click('today-only');
  await act(() => {
    el<HTMLSelectElement>('instance-filter').value = 'demo';
    el('instance-filter').dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(el('status-trigger').getAttribute('aria-label')).toBe(
    'Filters, 3 active',
  );
  await click('reset-all-filters');
  expect(el<HTMLInputElement>('today-only').checked).toBe(false);
  expect(el<HTMLSelectElement>('instance-filter').value).toBe('');
  expect(el<HTMLInputElement>('all-statuses').checked).toBe(true);
  expect(el('status-trigger').getAttribute('aria-label')).toBe('Filters');
  expect(el('status-panel').hidden).toBe(false);
});

it.each([false, true])(
  'keeps independent tag counts and restores focus after removing chips with an active date filter set to %s',
  async (withDate) => {
    const tags = [
      { id: 'api', name: 'API', color: 'Teal' },
      { id: 'bug', name: 'Bug', color: 'Red' },
    ];
    const tagEntries = [
      { ...entries[0], task: { ...entries[0].task, tagIds: ['api', 'bug'] } },
      { ...entries[1], task: { ...entries[1].task, tagIds: ['bug'] } },
      entries[2],
    ];
    function TaggedHarness() {
      const defaults = useTags();
      const [tagIds, setTags] = useState(['api', 'bug']);
      return (
        <TagContext.Provider
          value={{
            ...defaults,
            tags,
            tagIds,
            chooseTag: (id) => setTags(tagIds.filter((value) => value !== id)),
          }}
        >
          <Harness tagEntries={tagEntries} />
        </TagContext.Provider>
      );
    }
    await act(() => root.render(<TaggedHarness />));
    await click('status-trigger');
    expect(el('status-trigger').getAttribute('aria-label')).toBe(
      'Filters, 1 active',
    );
    expect(
      Array.from(
        container.querySelectorAll('.filter-tags .option-count'),
        (node) => node.textContent,
      ),
    ).toEqual(['1', '2', '1']);
    if (withDate) {
      await click('date-row');
      await act(() =>
        container
          .querySelector<HTMLButtonElement>('.preset-dates button')!
          .click(),
      );
    }
    await click('done-status');
    for (const id of ['api', 'bug']) {
      await act(() =>
        container
          .querySelector<HTMLButtonElement>(`[data-remove-tag="${id}"]`)!
          .click(),
      );
      if (id === 'api')
        expect(document.activeElement?.getAttribute('data-remove-tag')).toBe(
          'bug',
        );
    }
    expect(document.activeElement?.id).toBe(
      withDate ? 'edit-dates' : 'status-trigger',
    );
  },
);
