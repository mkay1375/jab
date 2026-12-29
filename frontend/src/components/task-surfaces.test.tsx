import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardSnapshot, TaskEntry } from '../lib/types.ts';
import type { TaskActions } from '../lib/task-actions.ts';
import { TaskCard, TaskListEntry } from './task-card.tsx';
import { BriefingProjects } from './briefing-projects.tsx';
import { copyText, groupUpdates } from './briefing-report.tsx';
import {
  AutoResolveControl,
  InlineEditor,
  ServerOffsetContext,
  useServerOffset,
  StatusView,
  TaskMarkdown,
  useNativeDialog,
} from './task-shared.tsx';

const snapshot = (): BoardSnapshot => ({
  serverNow: Date.now(),
  historySince: 0,
  hasMore: false,
  loadedDays: 1,
  lastSync: null,
  refreshing: false,
  githubRefreshing: false,
  sources: {},
  columnLayout: null,
  instances: [{ id: 'demo', name: 'Codex', enabled: true, custom: false }],
  autoResolve: {
    enabled: false,
    resolvePulls: true,
    delaySeconds: 30,
    shortTaskSeconds: 120,
    maxUserMessages: 3,
  },
  tasks: [],
  pollSeconds: 60,
});
const entry = (): TaskEntry => ({
  kind: 'chat',
  lane: 'open',
  task: {
    id: 'sample',
    instanceId: 'demo',
    title: 'Sample task',
    codexStatus: 'Codex running',
    note: 'An existing note.',
    openUrl: 'codex://threads/sample',
    cwd: '/workspace/demo-project',
  },
  status: { kind: 'progress', label: 'Codex running', icon: 'clock' },
});
const actions = (): TaskActions => ({
  pending: new Map(),
  moveErrors: new Map(),
  autoPending: new Set(),
  cancelPending: new Set(),
  terminalPending: new Set(),
  error: '',
  announcement: '',
  notify: vi.fn(),
  moveTask: vi.fn(async () => {}),
  markColumnDone: vi.fn(async () => {}),
  setAutoResolve: vi.fn(async () => {}),
  cancelAutoResolve: vi.fn(async () => {}),
  editTask: vi.fn(async () => {}),
  openTerminal: vi.fn(async () => {}),
  linkPull: vi.fn(async () => {}),
});
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps ranked cards for ongoing work and shows one live row for a merged task that stayed open', async () => {
  const item = {
    id: 'sample',
    sourceId: 'api',
    project: 'API',
    title: 'Check response',
    state: 'Open',
    detail: 'Open',
    evidence: 'Saved evidence',
    at: null,
  };
  const group = (name: string, id: string) => ({
    name,
    summary: '',
    sources: [{ id, label: name }],
    card: {
      done: { text: name + ' updated', refs: [] },
      doing: { text: 'Still active', refs: [id] },
      next: { text: 'Check again', refs: [] },
    },
  });
  const report = {
    narrative: true,
    date: '2026-03-10',
    generatedAt: 1,
    instance: 'Demo',
    heading: '',
    lead: '',
    warning: '',
    groups: [group('Web', 'web'), group('API', 'api')],
    done: [{ ...item, state: 'Merged', title: 'PR #1 · Check response' }],
    open: [
      item,
      {
        ...item,
        sourceId: 'web',
        id: 'running',
        running: true,
        changed: false,
        state: 'Marked resolved',
        title: 'Still running',
      },
    ],
    next: [],
  };
  await act(() =>
    root.render(
      <BriefingProjects
        report={report}
        entries={[entry()]}
        actions={actions()}
        busy={false}
        cardClick="details"
        onOpenDetails={vi.fn()}
        onSelect={vi.fn()}
        onCopy={vi.fn()}
        onGroup={vi.fn()}
      />,
    ),
  );
  expect(
    [...container.querySelectorAll('h2')].map((h) => h.textContent),
  ).toEqual(['Web', 'API']);
  expect(container.querySelector('.brief-quiet')).toBeNull();
  expect(container.querySelectorAll('.story-task')).toHaveLength(2);
  expect(container.querySelector('.story-task')?.textContent).toContain(
    'در حال اجرا',
  );
  expect(container.textContent).not.toContain('PR #1');
  const search = container.querySelector<HTMLInputElement>(
    '[aria-label="Search briefing tasks"]',
  )!;
  await act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(search, 'PR #1');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.querySelectorAll('.story-task')).toHaveLength(1);
  expect(container.querySelector('.story-task')?.textContent).toContain(
    'Check response',
  );
  expect(copyText(report)).toMatch(/Web updated[\s\S]+API updated/);
  expect(copyText(report)).not.toContain('Saved evidence');
  const regrouped = {
    ...report,
    groups: report.groups.map((g) => ({ ...g, card: undefined })),
  };
  expect(groupUpdates(regrouped).quiet).toHaveLength(0);
  expect(copyText(regrouped)).toContain('۱ تسک در حال اجرا بود.');
  expect(copyText(regrouped)).not.toContain('Web updated');
  const pending = {
    ...regrouped,
    earlier: true,
    done: [],
    open: [
      { ...item, changed: false, pending: true, state: 'Waiting for approval' },
    ],
  };
  expect(groupUpdates(pending).active.map((g) => g.name)).toEqual(['API']);
  expect(copyText(pending)).toContain('۱ تسک منتظر پاسخ یا تأیید بود.');
  expect(
    groupUpdates({ ...pending, open: [{ ...pending.open[0], pending: false }] })
      .active,
  ).toHaveLength(0);
  expect(groupUpdates({ ...pending, earlier: false }).active).toHaveLength(0);
});

describe('task Markdown parity', () => {
  it('keeps title block markers literal while rendering inline formatting without nested links', () => {
    container.innerHTML = renderToStaticMarkup(
      <TaskMarkdown
        text={'# **Heading**\n- [reference](https://example.com)'}
        title
      />,
    );
    expect(container.textContent).toBe('# Heading\n- reference');
    expect(container.querySelector('strong')?.textContent).toBe('Heading');
    expect(container.querySelectorAll('h1,ul,li,a')).toHaveLength(0);
    expect(container.querySelectorAll('br')).toHaveLength(1);
  });
  it('renders soft line breaks and literal HTML without executing markup or fetching images', () => {
    container.innerHTML = renderToStaticMarkup(
      <TaskMarkdown
        text={
          'First line\nSecond line\n\n<div>\nLiteral text\n</div>\n\n![Image description](https://example.com/private.png)\n\n[Unsafe](javascript:alert(1))'
        }
      />,
    );
    expect(container.querySelectorAll('br').length).toBeGreaterThanOrEqual(3);
    expect(container.textContent).toContain('<div>');
    expect(container.textContent).toContain('</div>');
    expect(container.textContent).toContain('Image description');
    expect(container.querySelectorAll('img,script')).toHaveLength(0);
    expect(container.querySelector('a')?.getAttribute('href')).not.toContain(
      'javascript:',
    );
  });
  it('uses the single-line placeholder only for explicitly pending titles', () => {
    expect(
      renderToStaticMarkup(<TaskMarkdown text="A title" title />),
    ).not.toContain('task-title-placeholder');
    const pending = renderToStaticMarkup(
      <TaskMarkdown text="" title pending />,
    );
    expect(pending).toContain('task-title-placeholder');
    expect(pending).toContain('Waiting for a title');
  });
});

it('advances running time from a fixed server snapshot instead of freezing its clock', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  const board = snapshot();
  board.serverNow = 120000;
  const item = entry();
  item.task.turn = { id: 'turn', startedAt: 60000 };
  function Lane({ card }: { card: string }) {
    const offset = useServerOffset(board.serverNow);
    return (
      <ServerOffsetContext.Provider value={offset}>
        <StatusView key={card} entry={item} board={board} />
      </ServerOffsetContext.Provider>
    );
  }
  await act(() => root.render(<Lane card="first" />));
  expect(container.textContent).toContain('1m 0s');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(container.textContent).toContain('1m 2s');
  // Scrolling into view mounts another timer from the same snapshot.
  await act(() => root.render(<Lane card="next" />));
  expect(container.textContent).toContain('1m 2s');
});

it('locks all pending card actions and exposes slow feedback while preserving a keyboard exit', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  const item = entry();
  const controller = actions();
  controller.pending = new Map([
    [item.task.id, { lane: 'resolved', startedAt: Date.now() }],
  ]);
  const onOpenDetails = vi.fn();
  await act(() =>
    root.render(
      <TaskCard
        entry={item}
        board={snapshot()}
        cardClick="codex"
        actions={controller}
        onOpenDetails={onOpenDetails}
      />,
    ),
  );
  const card = container.querySelector('.task-card')!;
  expect(card.getAttribute('data-task-pending')).toBe('resolved');
  expect(card.getAttribute('tabindex')).toBe('-1');
  expect(card.querySelectorAll('a[href]')).toHaveLength(0);
  expect(
    [...card.querySelectorAll<HTMLButtonElement>('button')].every(
      (button) => button.disabled,
    ),
  ).toBe(true);
  await act(() =>
    card.dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
  expect(onOpenDetails).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(card.textContent).toContain('Still resolving');
  expect(card.textContent).toContain('Taking longer than usual.');
});

it('retains the editor draft through server snapshots and rejects empty titles', async () => {
  const item = entry();
  const controller = actions();
  const finish = vi.fn();
  await act(() =>
    root.render(
      <InlineEditor
        task={item.task}
        field="title"
        actions={controller}
        onFinish={finish}
      />,
    ),
  );
  const input = container.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )!.set!;
  await act(() => {
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() =>
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(controller.editTask).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Enter a task title.');
  await act(() => {
    setter.call(input, 'A draft title');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() =>
    root.render(
      <InlineEditor
        task={{ ...item.task, title: 'A new server title' }}
        field="title"
        actions={controller}
        onFinish={finish}
      />,
    ),
  );
  expect(input.value).toBe('A draft title');
});

it('shows only the alternate footer action for the primary card-click preference', async () => {
  const item = entry();
  const controller = actions();
  const details = vi.fn();
  const render = (cardClick: 'codex' | 'details') => (
    <TaskCard
      entry={item}
      board={snapshot()}
      cardClick={cardClick}
      actions={controller}
      onOpenDetails={details}
    />
  );
  for (const preference of ['codex', 'details'] as const) {
    await act(() => root.render(render(preference)));
    expect(
      container.querySelector('.card-more-trigger, [role="menu"]'),
    ).toBeNull();
    expect(
      container.querySelector('.card-title-row [data-rename]'),
    ).toBeTruthy();
    expect(container.querySelector('.card-title-row [data-note]')).toBeTruthy();
    const alternate = container.querySelectorAll(
      '.card-footer [data-task-focus-role="alternate"]',
    );
    expect(alternate).toHaveLength(1);
    expect(alternate[0].getAttribute('data-task-focus-action')).toBe(
      preference === 'codex' ? 'details' : 'codex',
    );
    expect(
      container
        .querySelector('.task-title-open')
        ?.getAttribute('data-task-focus-action'),
    ).toBe(preference);
    if (preference === 'codex') {
      expect(
        container.querySelector('.card-footer .open-codex-link'),
      ).toBeNull();
    } else {
      expect(
        container.querySelector('.card-footer .open-details-button'),
      ).toBeNull();
      expect(alternate[0].getAttribute('href')).toContain('open-codex');
    }
    await act(() =>
      container
        .querySelector<HTMLButtonElement>(
          preference === 'codex'
            ? '.card-footer .open-details-button'
            : '.task-title-open',
        )!
        .click(),
    );
    expect(details).toHaveBeenLastCalledWith(item);
    await act(() =>
      container
        .querySelector<HTMLButtonElement>(
          '.card-footer [data-task-focus-role="terminal"]',
        )!
        .click(),
    );
    expect(controller.openTerminal).toHaveBeenLastCalledWith(item.task);
  }
});

it('opens unlinked tasks in details without a redundant footer shortcut', async () => {
  const item = entry();
  delete item.task.openUrl;
  const details = vi.fn();
  for (const preference of ['codex', 'details'] as const) {
    await act(() =>
      root.render(
        <TaskCard
          entry={item}
          board={snapshot()}
          cardClick={preference}
          actions={actions()}
          onOpenDetails={details}
        />,
      ),
    );
    expect(
      container.querySelector(
        '.card-actions [data-task-focus-role="alternate"]',
      ),
    ).toBeNull();
    await act(() =>
      container.querySelector<HTMLButtonElement>('.task-title-open')!.click(),
    );
    expect(details).toHaveBeenLastCalledWith(item);
  }
});

it('clears a backdrop pointer gesture when a native dialog closes before reopening', async () => {
  const close = vi.fn();
  const prototype = HTMLDialogElement.prototype;
  const oldShow = Object.getOwnPropertyDescriptor(prototype, 'showModal');
  const oldClose = Object.getOwnPropertyDescriptor(prototype, 'close');
  Object.defineProperty(prototype, 'showModal', {
    configurable: true,
    value() {
      (this as HTMLDialogElement).setAttribute('open', '');
    },
  });
  Object.defineProperty(prototype, 'close', {
    configurable: true,
    value() {
      (this as HTMLDialogElement).removeAttribute('open');
      (this as HTMLDialogElement).dispatchEvent(new Event('close'));
    },
  });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  function Harness({ open }: { open: boolean }) {
    const ref = useRef<HTMLDialogElement>(null);
    useNativeDialog(ref, open, close);
    return <dialog ref={ref}>Synthetic dialog</dialog>;
  }
  try {
    await act(() => root.render(<Harness open />));
    const dialog = container.querySelector('dialog')!;
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 50, 50),
    );
    dialog.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 80,
        clientY: 80,
      }),
    );
    await act(() => dialog.close());
    await act(() => root.render(<Harness open={false} />));
    await act(() => root.render(<Harness open />));
    dialog.dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 80, clientY: 80 }),
    );
    expect(close).not.toHaveBeenCalled();
    dialog.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 80,
        clientY: 80,
      }),
    );
    dialog.dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 80, clientY: 80 }),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    if (oldShow) Object.defineProperty(prototype, 'showModal', oldShow);
    else Reflect.deleteProperty(prototype, 'showModal');
    if (oldClose) Object.defineProperty(prototype, 'close', oldClose);
    else Reflect.deleteProperty(prototype, 'close');
  }
});

it.each([false, true])(
  'keeps direct card actions and linked PRs (On Hold: %s)',
  async (later) => {
    const item = entry();
    item.lane = later ? 'later' : 'open';
    item.task = {
      ...item.task,
      later,
      autoResolveOverride: false,
      pull: {
        number: 42,
        url: 'https://github.com/example/demo-project/pull/42',
        repository: 'example/demo-project',
      },
    };
    const controller = actions();
    const render = () => (
      <TaskCard
        entry={item}
        board={snapshot()}
        cardClick="codex"
        actions={controller}
        onOpenDetails={vi.fn()}
      />
    );
    await act(() => root.render(render()));
    const card = container.querySelector('.task-card')!;
    const hold = card.querySelector<HTMLButtonElement>(
      '.card-footer .card-actions [data-later]',
    )!;
    const link = card.querySelector<HTMLAnchorElement>(
      '.card-footer > .pr-number',
    )!;
    expect(hold.getAttribute('aria-label')).toBe(
      (later ? 'Move to Open: ' : 'Move to On Hold: ') + item.task.title,
    );
    expect(hold.textContent).toBe('');
    expect(hold.dataset.taskFocusKey).toBe('chat:' + item.task.id);
    expect(hold.dataset.taskFocusRole).toBe('later');
    expect(hold.dataset.taskFocusAction).toBe('later');
    expect(
      card.querySelectorAll('.card-actions > button, .card-actions > a'),
    ).toHaveLength(4);
    expect(
      card.querySelector('.card-more-menu, .card-more-trigger'),
    ).toBeNull();
    expect(link.textContent).toBe('#42');
    expect(link.href).toBe('https://github.com/example/demo-project/pull/42');
    expect(link.target).toBe('_blank');
    expect(card.querySelectorAll('[data-auto-reset]')).toHaveLength(0);
    await act(() => hold.click());
    expect(controller.moveTask).toHaveBeenLastCalledWith(
      item.task,
      later ? 'open' : 'later',
      'later',
    );
    hold.focus();
    controller.pending = new Map([
      [item.task.id, { lane: later ? 'open' : 'later', startedAt: Date.now() }],
    ]);
    await act(() => root.render(render()));
    expect(hold.disabled).toBe(true);
    expect(link.getAttribute('href')).toBeNull();
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(link.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(card);
    await act(() => hold.click());
    expect(controller.moveTask).toHaveBeenCalledOnce();
  },
);

it('omits task-default reset on cards while retaining it in details and list controls', async () => {
  const item = entry();
  item.task.autoResolveOverride = false;
  const controller = actions();
  await act(() =>
    root.render(
      <>
        {['card', 'detail', 'list'].map((location) => (
          <section key={location} data-location={location}>
            <AutoResolveControl
              task={item.task}
              board={snapshot()}
              actions={controller}
              location={location}
            />
          </section>
        ))}
      </>,
    ),
  );
  expect(
    container.querySelector('[data-location="card"] [data-auto-reset]'),
  ).toBeNull();
  for (const location of ['detail', 'list']) {
    const reset = container.querySelector<HTMLButtonElement>(
      '[data-location="' + location + '"] [data-auto-reset]',
    )!;
    expect(reset).not.toBeNull();
    await act(() => reset.click());
    expect(controller.setAutoResolve).toHaveBeenLastCalledWith(
      item.task,
      null,
      location,
    );
  }
});

it('updates the runtime style on a memoized card without restarting its timer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const item = entry();
  item.task.turn = { id: 'turn', startedAt: 100_000 };
  const props = {
    entry: item,
    board: snapshot(),
    cardClick: 'codex' as const,
    actions: actions(),
    onOpenDetails: vi.fn(),
  };
  await act(() => root.render(<TaskCard {...props} />));
  const timer = container.querySelector('[data-running-start]')!;
  expect(container.querySelector('.task-runtime-bar')).not.toBeNull();
  await act(() => root.render(<TaskCard {...props} runtimeIndicator="edge" />));
  expect(container.querySelector('.task-runtime-edge')).not.toBeNull();
  expect(container.querySelector('.task-runtime-fill')).toBeNull();
  await act(() =>
    root.render(<TaskCard {...props} runtimeIndicator="aurora" />),
  );
  const canvas = container.querySelector('.task-runtime-aurora canvas');
  expect(canvas).not.toBeNull();
  expect(container.querySelector('.task-runtime-edge')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(container.querySelector('.task-runtime-aurora canvas')).toBe(canvas);
  await act(() => root.render(<TaskCard {...props} runtimeIndicator="off" />));
  expect(container.querySelector('.task-runtime')).toBeNull();
  expect(container.querySelector('[data-running-start]')).toBe(timer);
  expect(timer.textContent).toContain('15m 1s');
});

it('retains connected running indicators through metadata, title, note, and footer control updates', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(2_799_000);
  const item = entry();
  item.task.turn = { id: 'running-turn', startedAt: 1_000_000 };
  const controller = actions();
  const render = (next: TaskEntry) => (
    <TaskCard
      entry={next}
      board={snapshot()}
      cardClick="codex"
      actions={controller}
      onOpenDetails={vi.fn()}
    />
  );
  await act(() => root.render(render(item)));
  const card = container.querySelector('.task-card')!;
  const indicators = {
    footer: card.querySelector('.card-footer')!,
    status: card.querySelector('.status.progress')!,
    dot: card.querySelector('.status-dot')!,
    timer: card.querySelector('[data-running-start]')!,
    runtime: card.querySelector<HTMLElement>('.task-runtime')!,
    fill: card.querySelector('.task-runtime-fill')!,
  };
  const removals: Node[] = [];
  const pulseClassChanges: MutationRecord[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const removed of record.removedNodes) {
        if (
          Object.values(indicators).some(
            (indicator) => removed === indicator || removed.contains(indicator),
          )
        )
          removals.push(removed);
      }
      if (
        record.type === 'attributes' &&
        record.target === indicators.dot &&
        record.attributeName === 'class'
      )
        pulseClassChanges.push(record);
    }
  });
  observer.observe(card, { subtree: true, childList: true, attributes: true });
  const progress =
    indicators.runtime.style.getPropertyValue('--runtime-progress');
  try {
    for (let index = 1; index <= 3; index++) {
      const updated: TaskEntry = {
        ...item,
        task: {
          ...item.task,
          title: 'Updated title ' + index,
          note: index % 2 ? 'Updated note' : '',
          pull:
            index === 2
              ? undefined
              : {
                  number: 42 + index,
                  url:
                    'https://github.com/example/demo-project/pull/' +
                    (42 + index),
                  repository: 'example/demo-project',
                },
        },
      };
      await act(() => root.render(render(updated)));
      for (const [name, selector] of Object.entries({
        footer: '.card-footer',
        status: '.status.progress',
        dot: '.status-dot',
        timer: '[data-running-start]',
        runtime: '.task-runtime',
        fill: '.task-runtime-fill',
      })) {
        expect(card.querySelector(selector)).toBe(
          indicators[name as keyof typeof indicators],
        );
      }
      await act(() =>
        card.querySelector<HTMLButtonElement>('[data-later]')!.click(),
      );
      expect(controller.moveTask).toHaveBeenLastCalledWith(
        updated.task,
        'later',
        'later',
      );
    }
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(indicators.runtime.dataset.runtimePhase).toBe('1');
    expect(
      indicators.runtime.style.getPropertyValue('--runtime-progress'),
    ).not.toBe(progress);
    expect(indicators.timer.textContent).toContain('30m 1s');
    expect(card.querySelector('.status-dot')).toBe(indicators.dot);
    expect(card.querySelector('.task-runtime-fill')).toBe(indicators.fill);
    expect(
      Object.values(indicators).every((indicator) => indicator.isConnected),
    ).toBe(true);
    expect(removals).toHaveLength(0);
    expect(pulseClassChanges).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
});

it('preserves an untimed pulse until timing arrives, replaces indicators for a new turn, and removes them on completion', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(200000);
  const item = entry();
  const controller = actions();
  const render = (next: TaskEntry) => (
    <TaskCard
      entry={next}
      board={snapshot()}
      cardClick="codex"
      actions={controller}
      onOpenDetails={vi.fn()}
    />
  );
  await act(() => root.render(render(item)));
  const untimed = container.querySelector('.status-dot');
  await act(() =>
    root.render(
      render({
        ...item,
        task: { ...item.task, title: 'Fresh metadata', note: '' },
      }),
    ),
  );
  expect(container.querySelector('.status-dot')).toBe(untimed);
  expect(container.querySelector('.task-runtime')).toBeNull();
  const timed = {
    ...item,
    task: { ...item.task, turn: { id: 'turn-one', startedAt: 100000 } },
  };
  await act(() => root.render(render(timed)));
  const firstDot = container.querySelector('.status-dot');
  const firstRuntime = container.querySelector('.task-runtime');
  expect(firstDot).not.toBe(untimed);
  expect(firstRuntime).not.toBeNull();
  const next = {
    ...timed,
    task: { ...timed.task, turn: { id: 'turn-two', startedAt: 150000 } },
  };
  await act(() => root.render(render(next)));
  expect(container.querySelector('.status-dot')).not.toBe(firstDot);
  expect(container.querySelector('.task-runtime')).not.toBe(firstRuntime);
  expect(
    container.querySelector<HTMLElement>('.task-runtime')?.dataset.runtimeStart,
  ).toBe('150000');
  await act(() =>
    root.render(
      render({
        ...next,
        status: { kind: 'complete', label: 'Turn completed', icon: 'check' },
        task: {
          ...next.task,
          codexStatus: 'Last turn completed',
          turn: { ...next.task.turn, completedAt: 200000 },
        },
      }),
    ),
  );
  expect(container.querySelector('.status-dot')).toBeNull();
  expect(container.querySelector('.task-runtime')).toBeNull();
  expect(
    container.querySelector('.status.complete')?.getAttribute('title'),
  ).toBe('Turn completed');
});

it('selects a custom destination from List without opening details and explains paused auto-resolution', async () => {
  const board = snapshot();
  board.columns = [
    { id: 'open', name: 'Open' },
    { id: 'custom-qa', name: 'QA', color: 'Teal' },
  ];
  const item = entry();
  item.lane = 'custom-qa';
  item.task.columnId = item.lane;
  item.task.later = true;
  const controller = actions();
  const onOpenDetails = vi.fn();
  await act(() =>
    root.render(
      <TaskListEntry
        entry={item}
        board={board}
        cardClick="details"
        actions={controller}
        onOpenDetails={onOpenDetails}
      />,
    ),
  );
  const select = container.querySelector<HTMLSelectElement>(
    '.task-column-select',
  )!;
  expect(select.value).toBe('custom-qa');
  expect(
    container.querySelector<HTMLButtonElement>('.task-auto-icon')?.disabled,
  ).toBe(true);
  await act(() => {
    select.click();
    select.value = 'open';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(controller.moveTask).toHaveBeenCalledWith(item.task, 'open');
  expect(onOpenDetails).not.toHaveBeenCalled();
});

it.each([TaskCard, TaskListEntry])(
  'marks generated chats with an icon and uses their independent clock default %#',
  async (Surface) => {
    const item = entry();
    item.task.codexGenerated = true;
    const board = snapshot();
    board.autoResolve.generatedEnabled = true;
    const onOpenDetails = vi.fn();
    const render = () =>
      act(() =>
        root.render(
          <Surface
            entry={item}
            board={board}
            cardClick="details"
            actions={actions()}
            onOpenDetails={onOpenDetails}
          />,
        ),
      );
    await render();
    const marker = container.querySelector<HTMLButtonElement>('.origin-icon')!;
    expect(marker.getAttribute('aria-label')).toBe('Codex-generated chat');
    expect(marker.textContent).toBe('');
    expect(
      container.querySelector('.task-auto-icon')?.getAttribute('aria-pressed'),
    ).toBe('true');
    await act(() => marker.click());
    expect(onOpenDetails).not.toHaveBeenCalled();
    expect(document.querySelector('[role=tooltip]')?.textContent).toBe(
      'Codex-generated chat',
    );
    item.task.autoResolveOverride = false;
    await render();
    expect(
      container.querySelector('.task-auto-icon')?.getAttribute('aria-pressed'),
    ).toBe('false');
    item.task.codexGenerated = false;
    await render();
    expect(container.querySelector('.origin-icon')).toBeNull();
  },
);
