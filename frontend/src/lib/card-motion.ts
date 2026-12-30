import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { taskHighlight } from '../../../public/board-model.js';
import type { TaskEntry } from './types.ts';

interface ScrollSnapshot {
  viewport: Window | null;
  left: number;
  top: number;
  ancestors: { element: HTMLElement; left: number; top: number }[];
}
function captureScroll(element: HTMLElement): ScrollSnapshot {
  const document = element.ownerDocument;
  const viewport = document.defaultView;
  const ancestors: ScrollSnapshot['ancestors'] = [];
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    // Root scrolling is represented by the viewport, never by both html/body and window.
    if (
      parent !== document.documentElement &&
      parent !== document.body &&
      parent !== document.scrollingElement
    ) {
      ancestors.push({
        element: parent,
        left: parent.scrollLeft,
        top: parent.scrollTop,
      });
    }
  }
  return {
    viewport,
    left: viewport?.scrollX || 0,
    top: viewport?.scrollY || 0,
    ancestors,
  };
}
function scrollAdjustedRect({
  rect,
  scroll,
}: {
  rect: DOMRect;
  scroll: ScrollSnapshot;
}) {
  let left = (scroll.viewport?.scrollX || 0) - scroll.left;
  let top = (scroll.viewport?.scrollY || 0) - scroll.top;
  for (const before of scroll.ancestors) {
    left += before.element.scrollLeft - before.left;
    top += before.element.scrollTop - before.top;
  }
  return {
    left: rect.left - left,
    top: rect.top - top,
    width: rect.width,
    height: rect.height,
  };
}

interface Position {
  element: HTMLElement;
  rect: DOMRect;
  scroll: ScrollSnapshot;
  lane: string;
  parent: HTMLElement | null;
  index: number;
}
type Positions = Map<string, Position>;
const reducedQuery = '(prefers-reduced-motion: reduce)';
function stripIdentity(element: HTMLElement) {
  element.inert = true;
  element.setAttribute('aria-hidden', 'true');
  element.removeAttribute('id');
  element
    .querySelectorAll('[id]')
    .forEach((node) => node.removeAttribute('id'));
}
function capture(root: HTMLElement, reduced: boolean): Positions {
  const positions: Positions = new Map();
  if (reduced || root.hidden || root.ownerDocument.hidden) return positions;
  let index = 0;
  for (const element of root.querySelectorAll<HTMLElement>('.task-card')) {
    if (element.closest('.project-collapsed, .column-collapsed, [hidden]'))
      continue;
    const rect = element.getBoundingClientRect();
    const key = element.dataset.highlightKey;
    if (!key || !rect.width || !rect.height) continue;
    const position: Position = {
      rect,
      scroll: captureScroll(element),
      element,
      lane: element.closest('.lane')?.id || '',
      parent: element.parentElement,
      index: index++,
    };
    positions.set(key, position);
  }
  return positions;
}

export function createCardMotion(
  root: HTMLElement,
  reducedMotion = matchMedia(reducedQuery),
) {
  const document = root.ownerDocument;
  const viewport = document.defaultView || window;
  const active = new Set<() => void>();
  let previous: Positions = new Map();
  let previousContext: string | undefined;
  let previousLayout: string | undefined;
  let landing: { element: HTMLElement; rect: DOMRect } | undefined;
  function clear() {
    landing = undefined;
    for (const cleanup of [...active]) cleanup();
  }
  function play(
    element: HTMLElement,
    frames: Keyframe[],
    duration: number,
    ghost?: HTMLElement,
    onFinish?: () => void,
    easing = 'cubic-bezier(.22,1,.36,1)',
  ) {
    if (typeof element.animate !== 'function') {
      ghost?.remove();
      return;
    }
    let animation: Animation;
    try {
      animation = element.animate(frames, {
        duration,
        easing,
      });
    } catch {
      ghost?.remove();
      return;
    }
    const timer = setTimeout(() => cleanup(), duration + 80);
    const cleanup = () => {
      clearTimeout(timer);
      animation.cancel();
      ghost?.remove();
      active.delete(cleanup);
    };
    active.add(cleanup);
    animation.onfinish = () => {
      if (!active.has(cleanup)) return;
      cleanup();
      onFinish?.();
    };
  }
  function lift(
    before: Position,
    beforeRect: ReturnType<typeof scrollAdjustedRect>,
  ) {
    const ghost = before.element.cloneNode(true) as HTMLElement;
    stripIdentity(ghost);
    delete ghost.dataset.highlightKey;
    delete ghost.dataset.dragTask;
    ghost.classList.add('card-motion-ghost');
    ghost.classList.remove(
      'task-highlight-complete',
      'task-highlight-attention',
    );
    Object.assign(ghost.style, {
      left: `${beforeRect.left}px`,
      top: `${beforeRect.top}px`,
      width: `${before.rect.width}px`,
      height: `${before.rect.height}px`,
    });
    document.body.append(ghost);
    return ghost;
  }
  function flyToCollapsed(next: Positions, entries: readonly TaskEntry[]) {
    // Folded columns may have no mounted cards. Use the filtered model
    // to distinguish a lane change from a filter, deletion or fold.
    for (const lane of root.querySelectorAll<HTMLElement>(
      '.lane.column-collapsed',
    )) {
      const count = lane.querySelector<HTMLElement>('.lane-count');
      if (!count) continue;
      const target = count.getBoundingClientRect();
      if (!target.width || !target.height) continue;
      for (const entry of entries) {
        if ('lane-' + entry.lane !== lane.id) continue;
        const key = entry.kind + ':' + entry.task.id;
        const before = previous.get(key);
        if (!before || next.has(key) || before.lane === lane.id) continue;
        const from = scrollAdjustedRect(before);
        const scale = Math.min(
          target.width / from.width,
          target.height / from.height,
        );
        const dx =
          target.left + (target.width - from.width * scale) / 2 - from.left;
        const dy =
          target.top + (target.height - from.height * scale) / 2 - from.top;
        landing = { element: count, rect: target };
        const ghost = lift(before, from);
        play(
          ghost,
          [
            { transform: 'none', opacity: 1 },
            {
              transform: `translate(${dx * 0.18}px,${dy * 0.18 - 16}px) scale(.92)`,
              opacity: 1,
              offset: 0.26,
            },
            { opacity: 1, offset: 0.75 },
            {
              transform: `translate(${dx}px,${dy}px) scale(${scale})`,
              opacity: 0,
            },
          ],
          480,
          ghost,
          () =>
            play(
              count,
              [{ transform: 'scale(1.3)' }, { transform: 'none' }],
              220,
            ),
          'cubic-bezier(.33,0,.25,1)',
        );
      }
    }
  }
  function update(
    contextKey: string,
    layoutKey: string,
    entries: readonly TaskEntry[] = [],
  ) {
    if (root.classList.contains('card-dragging')) return;
    const next = capture(root, reducedMotion.matches);
    const elements = [...new Set(next.values())];
    const changed =
      new Set(previous.values()).size !== elements.length ||
      elements.some((position) => {
        const before = previous.get(
          position.element.dataset.highlightKey || '',
        );
        return (
          !before ||
          before.index !== position.index ||
          before.parent !== position.parent ||
          before.lane !== position.lane
        );
      });
    if (reducedMotion.matches || root.hidden || previousContext !== contextKey)
      clear();
    else if (previous.size && previousLayout !== layoutKey && changed) {
      clear();
      flyToCollapsed(next, entries);
      for (const position of elements) {
        const element = position.element;
        const before = previous.get(element.dataset.highlightKey || '');
        if (!before) {
          play(
            element,
            [
              { opacity: 0, transform: 'translateY(14px)' },
              { opacity: 1, transform: 'none' },
            ],
            280,
          );
          continue;
        }
        const beforeRect = scrollAdjustedRect(before);
        const dx = beforeRect.left - position.rect.left;
        const dy = beforeRect.top - position.rect.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        if (before.lane === position.lane) {
          play(
            element,
            [
              { transform: `translate(${dx}px,${dy}px)` },
              { transform: 'none' },
            ],
            380,
          );
          continue;
        }
        const ghost = lift(before, beforeRect);
        const tilt = Math.sign(-dx || -dy) * -1.3;
        play(element, [{ opacity: 0 }, { opacity: 0 }], 480);
        play(
          ghost,
          [
            {
              transform: 'translate(0,0) scale(1) rotate(0deg)',
              offset: 0,
            },
            {
              transform: `translate(${-dx * 0.12}px,${-dy * 0.12 - 16}px) scale(1.025) rotate(${tilt}deg)`,
              offset: 0.22,
            },
            {
              transform: `translate(${-dx * 0.75}px,${-dy * 0.75 - 24}px) scale(1.025) rotate(${tilt * 0.5}deg)`,
              offset: 0.62,
            },
            {
              transform: `translate(${-dx}px,${-dy}px) scale(${position.rect.width / before.rect.width},${position.rect.height / before.rect.height}) rotate(0deg)`,
              offset: 1,
            },
          ],
          480,
          ghost,
          () =>
            play(
              element,
              [
                { borderColor: 'var(--accent)' },
                { borderColor: 'var(--line)' },
              ],
              240,
            ),
        );
      }
    }
    previous = next;
    previousContext = contextKey;
    previousLayout = layoutKey;
  }
  function reset() {
    clear();
    previous = capture(root, reducedMotion.matches);
  }
  const visibility = () => {
    if (document.hidden) reset();
  };
  function onScroll() {
    // Removing the last card can clamp the page scroll before the next paint.
    // Keep the flight if its measured destination is still in the same place.
    if (!active.size) return;
    if (landing) {
      const now = landing.element.getBoundingClientRect();
      if (now.top === landing.rect.top && now.left === landing.rect.left)
        return;
    }
    clear();
  }
  function refreshPositions() {
    if (!root.classList.contains('card-dragging'))
      previous = capture(root, reducedMotion.matches);
  }
  root.addEventListener('board-layout-end', refreshPositions);
  document.addEventListener('board-card-drag-start', clear);
  viewport.addEventListener('resize', reset);
  document.addEventListener('scroll', onScroll, true);
  document.addEventListener('visibilitychange', visibility);
  reducedMotion.addEventListener('change', reset);
  return {
    root,
    update,
    clear,
    destroy() {
      clear();
      document.removeEventListener('board-card-drag-start', clear);
      viewport.removeEventListener('resize', reset);
      document.removeEventListener('scroll', onScroll, true);
      root.removeEventListener('board-layout-end', refreshPositions);
      document.removeEventListener('visibilitychange', visibility);
      reducedMotion.removeEventListener('change', reset);
      previous.clear();
    },
  };
}

export function useCardMotion(
  rootRef: RefObject<HTMLElement | null>,
  contextKey: string,
  layoutKey: string,
  entries: readonly TaskEntry[],
) {
  const controller = useRef<ReturnType<typeof createCardMotion> | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (controller.current?.root !== root) {
      controller.current?.destroy();
      controller.current = createCardMotion(root);
    }
    controller.current.update(contextKey, layoutKey, entries);
  });
  useLayoutEffect(
    () => () => {
      controller.current?.destroy();
      controller.current = null;
    },
    [],
  );
}

export interface TaskHighlightState {
  kind: 'attention' | 'complete';
  startedAt: number;
}
export function useTaskHighlights(
  entries: readonly TaskEntry[],
  soundEnabled: boolean,
) {
  const previous = useRef<Map<string, TaskEntry> | null>(null);
  const sweep = useRef<HTMLAudioElement | null>(null);
  const active = useRef(new Map<string, TaskHighlightState>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [highlights, setHighlights] = useState(
    new Map<string, TaskHighlightState>(),
  );
  useLayoutEffect(() => {
    const current = new Map(
      entries.map((entry) => [`${entry.kind}:${entry.task.id}`, entry]),
    );
    let changed = false;
    let moved = false;
    for (const [key, entry] of current) {
      const before = previous.current?.get(key);
      if (before && before.lane !== entry.lane) moved = true;
      const kind = taskHighlight(before, entry) as
        TaskHighlightState['kind'] | null;
      if (kind) {
        clearTimeout(timers.current.get(key));
        const state = { kind, startedAt: performance.now() };
        active.current.set(key, state);
        timers.current.set(
          key,
          setTimeout(() => {
            if (active.current.get(key) !== state) return;
            active.current.delete(key);
            timers.current.delete(key);
            setHighlights(new Map(active.current));
          }, 1800),
        );
        changed = true;
      } else if (
        before &&
        (before.status.attention !== entry.status.attention ||
          before.task.sourceStatus !== entry.task.sourceStatus ||
          before.task.codexStatus !== entry.task.codexStatus) &&
        active.current.has(key)
      ) {
        clearTimeout(timers.current.get(key));
        timers.current.delete(key);
        active.current.delete(key);
        changed = true;
      }
    }
    for (const key of active.current.keys())
      if (!current.has(key)) {
        clearTimeout(timers.current.get(key));
        timers.current.delete(key);
        active.current.delete(key);
        changed = true;
      }
    previous.current = current;
    if (moved && soundEnabled) {
      const audio = (sweep.current ??= new Audio(
        new URL('../assets/soft-sweep.wav', import.meta.url).href,
      ));
      audio.currentTime = 0;
      // Browsers can block automatic moves from playing before user interaction.
      void audio.play().catch(() => {});
    }
    if (changed) setHighlights(new Map(active.current));
  }, [entries, soundEnabled]);
  useLayoutEffect(
    () => () => {
      timers.current.forEach((timer) => clearTimeout(timer));
      timers.current.clear();
      active.current.clear();
      previous.current = null;
    },
    [],
  );
  return highlights;
}

const textFields = ['.card-title-row h3', '.task-note'];
interface TextSnapshot {
  element: HTMLElement;
  html: string;
  text: string | null;
  rect: DOMRect;
  scroll: ScrollSnapshot;
  copy: HTMLElement;
}
export function createTaskTextMotion(
  card: HTMLElement,
  reducedMotion = matchMedia(reducedQuery),
) {
  const document = card.ownerDocument;
  const viewport = document.defaultView || window;
  let previous = new Map<string, TextSnapshot>();
  let active:
    | {
        animations: Animation[];
        ghosts: HTMLElement[];
        timer?: ReturnType<typeof setTimeout>;
      }
    | undefined;
  function clear() {
    if (!active) return;
    const current = active;
    active = undefined;
    clearTimeout(current.timer);
    current.animations.forEach((animation) => animation.cancel());
    current.ghosts.forEach((ghost) => ghost.remove());
  }
  function visible() {
    return (
      !reducedMotion.matches &&
      !document.hidden &&
      typeof card.animate === 'function' &&
      !card.closest('.project-collapsed, .column-collapsed, [hidden]')
    );
  }
  function snapshot() {
    const fields = new Map<string, TextSnapshot>();
    if (!visible()) return fields;
    for (const selector of textFields) {
      const element = card.querySelector<HTMLElement>(selector);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const style = viewport.getComputedStyle(element);
      const copy = element.cloneNode(true) as HTMLElement;
      stripIdentity(copy);
      copy.classList.add('task-text-ghost');
      Object.assign(copy.style, {
        left: `${rect.left + viewport.scrollX}px`,
        top: `${rect.top + viewport.scrollY}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        display: style.display,
        font: style.font,
        color: style.color,
        letterSpacing: style.letterSpacing,
        textAlign: style.textAlign,
        whiteSpace: style.whiteSpace,
      });
      fields.set(selector, {
        element,
        html: element.innerHTML,
        text: element.textContent,
        rect,
        scroll: captureScroll(element),
        copy,
      });
    }
    return fields;
  }
  function update() {
    const next = snapshot();
    const canAnimate = visible();
    if (!canAnimate || !next.size) {
      clear();
      previous = next;
      return;
    }
    const changed = [...next].filter(([selector, field]) => {
      const before = previous.get(selector);
      return (
        before &&
        before.html !== field.html &&
        (selector !== textFields[0] || before.text !== field.text)
      );
    });
    if (changed.length) {
      clear();
      if (canAnimate) {
        const current = {
          animations: [] as Animation[],
          ghosts: [] as HTMLElement[],
          timer: undefined as ReturnType<typeof setTimeout> | undefined,
        };
        active = current;
        try {
          for (const [selector, field] of changed) {
            const before = previous.get(selector)!;
            if (
              !before.rect.width ||
              !before.rect.height ||
              !field.rect.width ||
              !field.rect.height
            )
              continue;
            const ghost = before.copy;
            const beforeRect = scrollAdjustedRect(before);
            ghost.style.left = beforeRect.left + viewport.scrollX + 'px';
            ghost.style.top = beforeRect.top + viewport.scrollY + 'px';
            current.ghosts.push(ghost);
            document.body.append(ghost);
            current.animations.push(
              ghost.animate(
                [
                  { opacity: 1, transform: 'none' },
                  { opacity: 0, transform: 'translateY(-4px)' },
                ],
                { duration: 180, easing: 'ease-out', fill: 'forwards' },
              ),
              field.element.animate(
                [
                  {
                    opacity: 0,
                    transform: 'translateY(5px)',
                    height: `${before.rect.height}px`,
                    overflow: 'hidden',
                  },
                  {
                    opacity: 1,
                    transform: 'none',
                    height: `${field.rect.height}px`,
                    overflow: 'hidden',
                  },
                ],
                { duration: 320, easing: 'cubic-bezier(.2,.7,.2,1)' },
              ),
            );
          }
          let pending = current.animations.length;
          for (const animation of current.animations)
            animation.onfinish = () => {
              if (!--pending && active === current) clear();
            };
          current.timer = setTimeout(() => {
            if (active === current) clear();
          }, 400);
        } catch {
          clear();
        }
      }
    }
    previous = next;
  }
  function reset() {
    clear();
    previous = snapshot();
  }
  const visibility = () => {
    if (document.hidden) reset();
  };
  document.addEventListener('board-card-drag-start', clear);
  viewport.addEventListener('resize', reset);
  document.addEventListener('scroll', clear, true);
  document.addEventListener('visibilitychange', visibility);
  reducedMotion.addEventListener('change', reset);
  return {
    card,
    update,
    clear,
    destroy() {
      clear();
      document.removeEventListener('board-card-drag-start', clear);
      viewport.removeEventListener('resize', reset);
      document.removeEventListener('scroll', clear, true);
      document.removeEventListener('visibilitychange', visibility);
      reducedMotion.removeEventListener('change', reset);
      previous.clear();
    },
  };
}

export function useTaskTextMotion(
  cardRef: RefObject<HTMLElement | null>,
  titleVersion: unknown,
  noteVersion: unknown,
) {
  const controller = useRef<ReturnType<typeof createTaskTextMotion> | null>(
    null,
  );
  const version = useRef<{ title: unknown; note: unknown } | null>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (controller.current?.card !== card) {
      controller.current?.destroy();
      controller.current = createTaskTextMotion(card);
      version.current = null;
    }
    if (
      !version.current ||
      version.current.title !== titleVersion ||
      version.current.note !== noteVersion
    ) {
      controller.current.update();
      version.current = { title: titleVersion, note: noteVersion };
    }
  });
  useLayoutEffect(
    () => () => {
      controller.current?.destroy();
      controller.current = null;
      version.current = null;
    },
    [],
  );
}
