import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createCardMotion,
  createTaskTextMotion,
  useTaskHighlights,
} from './card-motion.ts';
import type { TaskEntry } from './types.ts';

interface FakeAnimation {
  cancel: ReturnType<typeof vi.fn>;
  onfinish: (() => void) | null;
}
interface Playback {
  element: HTMLElement;
  frames: Keyframe[];
  duration: number;
  animation: FakeAnimation;
}
const originalAnimate = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'animate',
);
const controllers: { destroy(): void }[] = [];
afterEach(() => {
  controllers.forEach((controller) => controller.destroy());
  controllers.length = 0;
  if (originalAnimate)
    Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function animationFixture() {
  vi.useFakeTimers();
  const playbacks: Playback[] = [];
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(
      this: HTMLElement,
      frames: Keyframe[],
      options: { duration: number },
    ) {
      const animation: FakeAnimation = { cancel: vi.fn(), onfinish: null };
      playbacks.push({
        element: this,
        frames,
        duration: options.duration,
        animation,
      });
      return animation as unknown as Animation;
    },
  });
  const media = Object.assign(new EventTarget(), {
    matches: false,
  }) as unknown as MediaQueryList;
  return { playbacks, media };
}
function boardFixture() {
  const animation = animationFixture();
  const root = document.createElement('div');
  const open = document.createElement('section');
  open.className = 'lane';
  open.id = 'lane-open';
  const later = document.createElement('section');
  later.className = 'lane';
  later.id = 'lane-later';
  const first = document.createElement('ul');
  const second = document.createElement('ul');
  open.append(first);
  later.append(second);
  root.append(open, later);
  document.body.append(root);
  const card = document.createElement('li');
  card.className = 'task-card';
  card.dataset.highlightKey = 'chat:demo';
  card.innerHTML = '<button id="demo-control">Example task</button>';
  first.append(card);
  let rect = { left: 0, top: 0, width: 300, height: 140 };
  vi.spyOn(card, 'getBoundingClientRect').mockImplementation(
    () => ({ ...rect }) as DOMRect,
  );
  const motion = createCardMotion(root, animation.media);
  controllers.push(motion);
  return {
    ...animation,
    root,
    card,
    first,
    second,
    motion,
    rect: (next: typeof rect) => {
      rect = next;
    },
  };
}
it('uses an inert cross-lane copy and retains in-flight animation through metadata snapshots', () => {
  const f = boardFixture();
  f.motion.update('same filters', 'open');
  f.second.append(f.card);
  f.rect({ left: 400, top: 50, width: 300, height: 140 });
  f.motion.update('same filters', 'later');
  const ghost = document.querySelector<HTMLElement>('.card-motion-ghost');
  expect(ghost?.inert).toBe(true);
  expect(ghost?.getAttribute('aria-hidden')).toBe('true');
  expect(ghost?.querySelector('[id]')).toBeNull();
  expect(f.playbacks.map((value) => value.duration)).toEqual([480, 480]);
  f.card.setAttribute('data-title', 'Metadata changed');
  f.rect({ left: 420, top: 70, width: 300, height: 140 });
  f.motion.update('same filters', 'later');
  expect(f.playbacks).toHaveLength(2);
  expect(
    f.playbacks.every((value) => !value.animation.cancel.mock.calls.length),
  ).toBe(true);
  f.playbacks.forEach((value) => value.animation.onfinish?.());
  expect(document.querySelector('.card-motion-ghost')).toBeNull();
});
it.each([-400, 400])(
  'keeps the lifted copy opaque and lands flush at a differently sized destination (x: %s)',
  (left) => {
    const f = boardFixture();
    f.motion.update('all', 'open');
    f.second.append(f.card);
    f.rect({ left, top: 50, width: 240, height: 210 });
    f.motion.update('all', 'later');
    const [destination, flight] = f.playbacks;
    expect(destination.frames.every((frame) => frame.opacity === 0)).toBe(true);
    expect(flight.frames.every((frame) => frame.opacity === undefined)).toBe(
      true,
    );
    expect(flight.frames[1].transform).toContain(
      `rotate(${Math.sign(left) * -1.3}deg)`,
    );
    expect(flight.frames.at(-1)?.transform).toBe(
      `translate(${left}px,50px) scale(0.8,1.5) rotate(0deg)`,
    );
    destination.animation.onfinish?.();
    flight.animation.onfinish?.();
    expect(document.querySelector('.card-motion-ghost')).toBeNull();
    expect(f.playbacks.at(-1)?.element).toBe(f.card);
    expect(f.playbacks.at(-1)?.frames[0].borderColor).toBe('var(--accent)');
  },
);
it('reveals the real card on interruption without starting a stale landing cue', () => {
  const f = boardFixture();
  f.motion.update('all', 'open');
  f.second.append(f.card);
  f.rect({ left: 400, top: 50, width: 300, height: 140 });
  f.motion.update('all', 'later');
  f.motion.clear();
  f.playbacks.forEach((value) => value.animation.onfinish?.());
  expect(f.playbacks).toHaveLength(2);
  expect(
    f.playbacks.every((value) => value.animation.cancel.mock.calls.length),
  ).toBe(true);
  expect(document.querySelector('.card-motion-ghost')).toBeNull();
  expect(f.card.style.opacity).toBe('');
});
it('skips filter changes and active drag snapshots, and clears overlays on scroll or reduced motion', () => {
  const f = boardFixture();
  f.motion.update('all', 'open');
  f.root.classList.add('card-dragging');
  document.body.append(f.card);
  f.motion.update('all', 'open');
  f.first.append(f.card);
  f.root.classList.remove('card-dragging');
  f.motion.update('all', 'open');
  expect(f.playbacks).toHaveLength(0);
  f.second.append(f.card);
  f.rect({ left: 400, top: 50, width: 300, height: 140 });
  f.motion.update('filtered', 'later');
  expect(f.playbacks).toHaveLength(0);
  f.first.append(f.card);
  f.rect({ left: 0, top: 0, width: 300, height: 140 });
  f.motion.update('filtered', 'open');
  expect(f.playbacks).toHaveLength(2);
  document.dispatchEvent(new Event('scroll'));
  expect(document.querySelector('.card-motion-ghost')).toBeNull();
  Object.assign(f.media, { matches: true });
  f.media.dispatchEvent(new Event('change'));
  f.second.append(f.card);
  f.motion.update('filtered', 'later');
  expect(f.playbacks).toHaveLength(2);
});
it('fades rich-text changes without replacing canonical controls or restarting on unchanged text', () => {
  const { playbacks, media } = animationFixture();
  const card = document.createElement('li');
  card.className = 'task-card';
  card.innerHTML =
    '<div class="card-title-row"><h3><button>Original title</button></h3></div><div class="task-note"><p>Original note</p></div>';
  document.body.append(card);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      return {
        left: 30,
        top: 40,
        width: 280,
        height: this.textContent?.includes('Updated') ? 44 : 22,
      } as DOMRect;
    },
  );
  const motion = createTaskTextMotion(card, media);
  controllers.push(motion);
  motion.update();
  const title = card.querySelector('h3')!;
  title.innerHTML = '<button><strong>Updated title</strong></button>';
  card.querySelector('.task-note')!.innerHTML =
    '<p>Updated note<br>Second line</p>';
  const button = title.querySelector('button');
  const click = vi.fn();
  button?.addEventListener('click', click);
  motion.update();
  button?.click();
  expect(click).toHaveBeenCalledOnce();
  expect(title.querySelector('button')).toBe(button);
  expect(playbacks.map((value) => value.duration)).toEqual([
    180, 320, 180, 320,
  ]);
  expect(playbacks[1].frames.map((frame) => frame.height)).toEqual([
    '22px',
    '44px',
  ]);
  const ghosts = [
    ...document.querySelectorAll<HTMLElement>('.task-text-ghost'),
  ];
  expect(ghosts).toHaveLength(2);
  expect(
    ghosts.every(
      (ghost) => ghost.inert && ghost.getAttribute('aria-hidden') === 'true',
    ),
  ).toBe(true);
  motion.update();
  expect(playbacks).toHaveLength(4);
  expect(
    playbacks.every((value) => !value.animation.cancel.mock.calls.length),
  ).toBe(true);
  window.dispatchEvent(new Event('resize'));
  expect(document.querySelectorAll('.task-text-ghost')).toHaveLength(0);
  expect(title.style.height).toBe('');
});
it('skips title control-only changes and cleans superseded rich-text overlays', () => {
  const { playbacks, media } = animationFixture();
  const card = document.createElement('li');
  card.innerHTML =
    '<div class="card-title-row"><h3><a>Same title</a></h3></div><p class="task-note">Original note</p>';
  document.body.append(card);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 200,
    height: 20,
  } as DOMRect);
  const motion = createTaskTextMotion(card, media);
  controllers.push(motion);
  motion.update();
  card.querySelector('h3')!.innerHTML =
    '<button><strong>Same title</strong></button>';
  card.querySelector('.task-note')!.textContent = 'New note';
  motion.update();
  expect(playbacks).toHaveLength(2);
  const old = [...playbacks];
  card.querySelector('.task-note')!.textContent = 'Latest note';
  motion.update();
  expect(old.every((value) => value.animation.cancel.mock.calls.length)).toBe(
    true,
  );
  old.forEach((value) => value.animation.onfinish?.());
  expect(document.querySelectorAll('.task-text-ghost')).toHaveLength(1);
  motion.destroy();
  expect(document.querySelectorAll('.task-text-ghost')).toHaveLength(0);
});
it('keeps task highlights anchored to activity changes and expires after 1.8 seconds', async () => {
  vi.useFakeTimers();
  const environment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let highlights = new Map<string, { kind: string; startedAt: number }>();
  function Harness({ entries }: { entries: TaskEntry[] }) {
    highlights = useTaskHighlights(entries, false);
    return null;
  }
  const running: TaskEntry = {
    kind: 'chat',
    lane: 'open',
    status: { kind: 'progress', icon: 'clock', label: 'Codex running' },
    task: {
      id: 'demo',
      instanceId: 'demo',
      title: 'Example',
      codexStatus: 'Codex running',
      turn: { id: 'turn' },
    },
  };
  const completed: TaskEntry = {
    ...running,
    status: { kind: 'complete', icon: 'check', label: 'Turn completed' },
    task: { ...running.task, codexStatus: 'Last turn completed' },
  };
  try {
    await act(() => root.render(<Harness entries={[running]} />));
    expect(highlights.size).toBe(0);
    await act(() => root.render(<Harness entries={[completed]} />));
    expect(highlights.get('chat:demo')?.kind).toBe('complete');
    const start = highlights.get('chat:demo')?.startedAt;
    await act(() =>
      root.render(
        <Harness
          entries={[
            {
              ...completed,
              task: { ...completed.task, title: 'Metadata title' },
            },
          ]}
        />,
      ),
    );
    expect(highlights.get('chat:demo')?.startedAt).toBe(start);
    await act(() => vi.advanceTimersByTimeAsync(1799));
    expect(highlights.size).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(highlights.size).toBe(0);
  } finally {
    await act(() => root.unmount());
    delete environment.IS_REACT_ACT_ENVIRONMENT;
  }
});

it('clears in-flight movement overlays when a card pickup starts', () => {
  const f = boardFixture();
  f.motion.update('all', 'open');
  f.second.append(f.card);
  f.rect({ left: 400, top: 50, width: 300, height: 140 });
  f.motion.update('all', 'later');
  expect(document.querySelector('.card-motion-ghost')).not.toBeNull();
  f.root.dispatchEvent(new Event('board-card-drag-start', { bubbles: true }));
  expect(document.querySelector('.card-motion-ghost')).toBeNull();
  expect(
    f.playbacks.every((value) => value.animation.cancel.mock.calls.length),
  ).toBe(true);
});

it('does no snapshot cloning, geometry reads, or style reads during repeated scrolls across a large board', () => {
  const { media } = animationFixture();
  const root = document.createElement('div');
  const lane = document.createElement('section');
  lane.className = 'lane';
  const list = document.createElement('ul');
  lane.append(list);
  root.append(lane);
  document.body.append(root);
  for (let index = 0; index < 100; index++) {
    const card = document.createElement('li');
    card.className = 'task-card';
    card.dataset.highlightKey = 'chat:sample-' + index;
    card.innerHTML =
      '<div class="card-title-row"><h3>Original title</h3></div><div class="task-note">Original note</div>';
    list.append(card);
    const text = createTaskTextMotion(card, media);
    controllers.push(text);
  }
  const geometry = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(30, 40, 280, 22));
  const clone = vi.spyOn(Node.prototype, 'cloneNode');
  const style = vi.spyOn(window, 'getComputedStyle');
  const board = createCardMotion(root, media);
  controllers.push(board);
  board.update('same', 'original');
  controllers
    .slice(0, 100)
    .forEach((controller) =>
      (controller as ReturnType<typeof createTaskTextMotion>).update(),
    );
  // Only title and note snapshots, no full card copies.
  expect(clone).toHaveBeenCalledTimes(200);
  clone.mockClear();
  geometry.mockClear();
  style.mockClear();
  for (let index = 0; index < 10; index++) {
    root.scrollLeft = index * 10;
    root.dispatchEvent(new Event('scroll'));
  }
  vi.runOnlyPendingTimers();
  expect(clone).not.toHaveBeenCalled();
  expect(geometry).not.toHaveBeenCalled();
  expect(style).not.toHaveBeenCalled();
  expect(
    document.querySelectorAll('.card-motion-ghost,.task-text-ghost'),
  ).toHaveLength(0);
});

it.each([false, true])(
  'rebases the next movement after nested and viewport scrolling without double-counting root scrolling (metadata refresh: %s)',
  (refreshMetadata) => {
    const f = boardFixture();
    vi.stubGlobal('scrollX', 0);
    vi.stubGlobal('scrollY', 0);
    f.motion.update('same', 'open');
    f.root.scrollLeft = 60;
    f.first.scrollTop = 25;
    Object.assign(window, { scrollX: 40, scrollY: 100 });
    document.documentElement.scrollLeft = 40;
    document.documentElement.scrollTop = 100;
    f.rect({ left: -100, top: -125, width: 300, height: 140 });
    f.root.dispatchEvent(new Event('scroll'));
    const sidebar = document.createElement('aside');
    document.body.append(sidebar);
    sidebar.scrollTop = 300;
    sidebar.dispatchEvent(new Event('scroll'));
    if (refreshMetadata) f.motion.update('same', 'open');
    expect(f.playbacks).toHaveLength(0);
    f.second.append(f.card);
    f.rect({ left: 300, top: -50, width: 300, height: 140 });
    f.motion.update('same', 'later');
    const ghost = document.querySelector<HTMLElement>('.card-motion-ghost');
    expect(ghost?.style.left).toBe('-100px');
    expect(ghost?.style.top).toBe('-125px');
    expect(f.playbacks).toHaveLength(2);
    expect(f.playbacks[1].frames.at(-1)?.transform).toContain(
      'translate(400px,75px)',
    );
    f.root.dispatchEvent(new Event('scroll'));
    expect(document.querySelector('.card-motion-ghost')).toBeNull();
    document.documentElement.scrollLeft = 0;
    document.documentElement.scrollTop = 0;
  },
);

it('retains the old rich text and height for the next fade after scrolling without rebuilding its snapshots', () => {
  const { playbacks, media } = animationFixture();
  vi.stubGlobal('scrollX', 0);
  vi.stubGlobal('scrollY', 0);
  const scroller = document.createElement('div');
  const nested = document.createElement('div');
  const card = document.createElement('li');
  card.className = 'task-card';
  card.innerHTML =
    '<div class="card-title-row"><h3><button>Original title</button></h3></div><div class="task-note">Original note</div>';
  nested.append(card);
  scroller.append(nested);
  document.body.append(scroller);
  let rect = new DOMRect(30, 40, 280, 22);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => rect,
  );
  const clone = vi.spyOn(Node.prototype, 'cloneNode');
  const motion = createTaskTextMotion(card, media);
  controllers.push(motion);
  motion.update();
  clone.mockClear();
  scroller.scrollLeft = 60;
  nested.scrollTop = 25;
  Object.assign(window, { scrollX: 40, scrollY: 100 });
  rect = new DOMRect(-70, -85, 280, 22);
  for (let index = 0; index < 10; index++)
    scroller.dispatchEvent(new Event('scroll'));
  expect(clone).not.toHaveBeenCalled();
  card.querySelector('h3')!.innerHTML =
    '<button><strong>Updated title</strong></button>';
  rect = new DOMRect(-70, -85, 280, 44);
  motion.update();
  const ghost = document.querySelector<HTMLElement>('.task-text-ghost');
  expect(ghost?.textContent).toBe('Original title');
  expect(ghost?.style.left).toBe('-30px');
  expect(ghost?.style.top).toBe('15px');
  expect(playbacks[1].frames.map((frame) => frame.height)).toEqual([
    '22px',
    '44px',
  ]);
  scroller.dispatchEvent(new Event('scroll'));
  expect(document.querySelector('.task-text-ghost')).toBeNull();
  expect(
    playbacks.every((playback) => playback.animation.cancel.mock.calls.length),
  ).toBe(true);
});

it('does not clone or read computed styles for reduced-motion, hidden, collapsed, or zero-size text', () => {
  const { playbacks, media } = animationFixture();
  const group = document.createElement('div');
  const card = document.createElement('li');
  card.innerHTML =
    '<div class="card-title-row"><h3>Original title</h3></div><p class="task-note">Original note</p>';
  group.append(card);
  document.body.append(group);
  const geometry = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 200, 20));
  const style = vi.spyOn(window, 'getComputedStyle');
  const clone = vi.spyOn(Node.prototype, 'cloneNode');
  const motion = createTaskTextMotion(card, media);
  controllers.push(motion);
  Object.assign(media, { matches: true });
  motion.update();
  expect(geometry).not.toHaveBeenCalled();
  Object.assign(media, { matches: false });
  card.hidden = true;
  motion.update();
  card.hidden = false;
  group.className = 'column-collapsed';
  motion.update();
  group.className = '';
  geometry.mockReturnValue(new DOMRect(0, 0, 0, 0));
  motion.update();
  expect(clone).not.toHaveBeenCalled();
  expect(style).not.toHaveBeenCalled();
  geometry.mockReturnValue(new DOMRect(0, 0, 200, 20));
  motion.update();
  expect(clone).toHaveBeenCalledTimes(2);
  card.querySelector('h3')!.textContent = 'Updated title';
  motion.update();
  expect(playbacks).toHaveLength(2);
});

it('lifts only the moved card into a collapsed count and tolerates a queued scroll', () => {
  const f = boardFixture();
  const clone = vi.spyOn(f.card, 'cloneNode');
  const lane = f.second.closest('.lane')!;
  lane.classList.add('column-collapsed');
  const count = document.createElement('span');
  count.className = 'lane-count';
  lane.prepend(count);
  const target = { left: 500, top: 100, width: 30, height: 20 };
  vi.spyOn(count, 'getBoundingClientRect').mockImplementation(
    () => ({ ...target }) as DOMRect,
  );
  f.motion.update('all', 'open');
  f.motion.update('all', 'open');
  expect(clone).not.toHaveBeenCalled();
  f.card.remove();
  f.motion.update('all', 'later', [
    { kind: 'chat', lane: 'later', task: { id: 'demo' } } as TaskEntry,
  ]);
  expect(clone).toHaveBeenCalledTimes(1);
  const [flight] = f.playbacks;
  expect(flight.element.classList.contains('card-motion-ghost')).toBe(true);
  expect(flight.element.dataset.highlightKey).toBeUndefined();
  expect(flight.frames.at(-1)).toMatchObject({
    transform: 'translate(500px,103px) scale(0.1)',
    opacity: 0,
  });
  document.dispatchEvent(new Event('scroll'));
  expect(flight.element.isConnected).toBe(true);
  flight.animation.onfinish?.();
  expect(flight.element.isConnected).toBe(false);
  expect(f.playbacks.at(-1)?.element).toBe(count);
});

it('does not fly a card when its own column folds', () => {
  const f = boardFixture();
  f.motion.update('all', 'open');
  const lane = f.first.closest('.lane')!;
  lane.classList.add('column-collapsed');
  const count = document.createElement('span');
  count.className = 'lane-count';
  lane.prepend(count);
  vi.spyOn(count, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(100, 50, 24, 20),
  );
  f.motion.update('all', 'other-update', [
    { kind: 'chat', lane: 'open', task: { id: 'demo' } } as TaskEntry,
  ]);
  expect(f.playbacks).toHaveLength(0);
});
