import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { TaskEntry } from './types.ts';
import { laneName } from './columns.ts';
import type { BoardLane } from './board-state.ts';

interface DragOptions {
  getEntry: (key: string) => TaskEntry | undefined;
  canDrag: (entry: TaskEntry) => boolean;
  move: (entry: TaskEntry, lane: BoardLane) => unknown;
  announce: (message: string) => void;
  onActiveChange: (key: string | undefined) => void;
}
interface DragState {
  card: HTMLElement;
  handle: HTMLElement;
  entry: TaskEntry;
  key: string;
  sourceLane: HTMLElement | null;
  active: boolean;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  pointerId?: number;
  timer?: number;
  placeholder?: HTMLElement;
  originalStyle?: string | null;
  target?: HTMLElement | null;
}

export function createCardDrag(
  root: HTMLElement,
  options: DragOptions,
  viewport: Window = window,
) {
  const document = root.ownerDocument;
  let drag: DragState | undefined;
  let frame: number | undefined;
  let swallowClick = false;
  const cleanups: (() => void)[] = [];
  function listen(
    target: EventTarget,
    name: string,
    handler: EventListener,
    config?: boolean | AddEventListenerOptions,
  ) {
    target.addEventListener(name, handler, config);
    cleanups.push(() => target.removeEventListener(name, handler, config));
  }
  const laneId = (lane?: HTMLElement | null) =>
    lane?.id.replace('lane-', '') as BoardLane | undefined;
  const lanes = () =>
    [...root.querySelectorAll<HTMLElement>('.lane')].filter(
      (lane) =>
        lane.id !== 'lane-todo' && !lane.hidden && lane.id.startsWith('lane-'),
    );
  function target(lane: HTMLElement | null) {
    if (!drag || lane === drag.target) return;
    drag.target?.classList.remove('card-drop-target');
    drag.target = lane;
    lane?.classList.add('card-drop-target');
    if (lane)
      options.announce(
        `Move to ${lane.querySelector('.column-name')?.textContent || laneName(undefined, laneId(lane)!)}. ${drag.pointerId === undefined ? 'Press Enter to drop.' : 'Release to drop.'}`,
      );
  }
  function laneAtPoint(x: number, y: number) {
    const hit = document.elementFromPoint(x, y);
    if (hit !== root) return hit?.closest<HTMLElement>('.lane') ?? null;

    // Split only the gaps between lanes. Outer margins still cancel the drop.
    let previous: HTMLElement | undefined;
    for (const lane of root.querySelectorAll<HTMLElement>(':scope > .lane')) {
      const rect = lane.getBoundingClientRect();
      if (!rect.width || y < rect.top || y > rect.bottom) continue;
      if (previous && x < rect.left) {
        const right = previous.getBoundingClientRect().right;
        return x - right <= rect.left - x ? previous : lane;
      }
      if (x < rect.right) return null;
      previous = lane;
    }
    return null;
  }
  function updatePointerTarget() {
    if (!drag) return;
    const lane = laneAtPoint(drag.x, drag.y);
    target(
      lane && lanes().includes(lane) && laneId(lane) !== drag.entry.lane
        ? lane
        : null,
    );
    return lane;
  }
  function positionCard() {
    if (!drag) return;
    drag.card.style.left = `${drag.x - drag.offsetX}px`;
    drag.card.style.top = `${drag.y - drag.offsetY}px`;
  }
  function scroll() {
    if (!drag?.active || drag.pointerId === undefined) return;
    const rect = root.getBoundingClientRect();
    const speed = (position: number, start: number, end: number) =>
      position < start + 40 ? -12 : position > end - 40 ? 12 : 0;
    root.scrollBy(
      speed(
        drag.x,
        Math.max(0, rect.left),
        Math.min(viewport.innerWidth, rect.right),
      ),
      0,
    );
    const body =
      updatePointerTarget()?.querySelector<HTMLElement>('.column-body');
    if (body && !body.hidden) {
      const bounds = body.getBoundingClientRect();
      body.scrollTop += speed(drag.y, bounds.top, bounds.bottom);
    }
    frame = viewport.requestAnimationFrame(scroll);
  }
  function finish(drop = false, focus = true) {
    if (!drag) return;
    const previous = drag;
    const entry = options.getEntry(previous.key);
    const destination = laneId(previous.target);
    const shouldMove =
      previous.active &&
      drop &&
      destination &&
      entry &&
      options.canDrag(entry) &&
      entry.lane !== destination &&
      previous.target &&
      lanes().includes(previous.target);
    drag = undefined;
    viewport.clearTimeout(previous.timer);
    if (frame !== undefined) viewport.cancelAnimationFrame(frame);
    frame = undefined;
    if (!previous.active) return;
    if (previous.pointerId !== undefined) {
      swallowClick = true;
      if (previous.card.hasPointerCapture?.(previous.pointerId))
        previous.card.releasePointerCapture(previous.pointerId);
    }
    previous.target?.classList.remove('card-drop-target');
    previous.card.classList.remove('card-is-dragging');
    if (previous.originalStyle == null) previous.card.removeAttribute('style');
    else previous.card.setAttribute('style', previous.originalStyle);
    previous.placeholder?.replaceWith(previous.card);
    root.classList.remove('card-dragging');
    document.documentElement.classList.remove('whole-card-dragging');
    if (focus && previous.handle.isConnected)
      previous.handle.focus({ preventScroll: true });
    options.onActiveChange(undefined);
    if (shouldMove && entry && destination)
      void options.move(entry, destination);
    else if (focus) options.announce('Move cancelled.');
  }
  function activate() {
    const current = drag;
    if (
      !current ||
      current.active ||
      !current.card.isConnected ||
      !options.canDrag(current.entry)
    )
      return;
    viewport.clearTimeout(current.timer);
    current.active = true;
    root.dispatchEvent(new Event('board-card-drag-start', { bubbles: true }));
    options.onActiveChange(current.key);
    const rect = current.card.getBoundingClientRect();
    const placeholder = document.createElement('li');
    placeholder.className = 'card-drag-placeholder';
    placeholder.setAttribute('aria-hidden', 'true');
    placeholder.style.height = `${rect.height}px`;
    placeholder.style.marginBottom = viewport.getComputedStyle(
      current.card,
    ).marginBottom;
    current.card.before(placeholder);
    current.placeholder = placeholder;
    current.originalStyle = current.card.getAttribute('style');
    current.card.classList.add('card-is-dragging');
    const width = Math.max(200, rect.width - 24);
    current.offsetX *= width / rect.width;
    Object.assign(current.card.style, {
      position: 'fixed',
      width: `${width}px`,
      height: 'auto',
      left: `${rect.left + 12}px`,
      top: `${rect.top - 4}px`,
      margin: '0',
    });
    document.body.append(current.card);
    root.classList.add('card-dragging');
    document.documentElement.classList.add('whole-card-dragging');
    if (current.pointerId !== undefined) {
      try {
        current.card.setPointerCapture(current.pointerId);
      } catch {
        finish();
        return;
      }
      positionCard();
      updatePointerTarget();
      frame = viewport.requestAnimationFrame(scroll);
    } else current.handle.focus({ preventScroll: true });
    options.announce(
      `Picked up ${current.entry.task.title}. Choose a lane; Escape cancels.`,
    );
  }
  function begin(
    card: HTMLElement,
    pointer?: {
      pointerId: number;
      x: number;
      y: number;
      startX: number;
      startY: number;
    },
  ) {
    if (drag) return false;
    const key = card.dataset.dragTask || '';
    const entry = options.getEntry(key);
    const handle = card.querySelector<HTMLElement>('.card-drag-handle');
    if (!entry || !handle || entry.kind !== 'chat' || !options.canDrag(entry))
      return false;
    const rect = card.getBoundingClientRect();
    drag = {
      card,
      handle,
      entry,
      key,
      sourceLane: card.closest('.lane'),
      active: false,
      offsetX: pointer ? pointer.x - rect.left : rect.width / 2,
      offsetY: pointer ? pointer.y - rect.top : rect.height / 2,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      startX: 0,
      startY: 0,
      ...pointer,
    };
    return true;
  }
  listen(document, 'pointerdown', (event) => {
    const pointer = event as PointerEvent;
    if (
      pointer.isPrimary === false ||
      (drag?.pointerId !== undefined && drag.pointerId !== pointer.pointerId)
    )
      return;
    if (drag) finish();
    swallowClick = false;
    const handle = (
      event.target instanceof Element ? event.target : null
    )?.closest('.card-drag-handle');
    const card = handle?.closest<HTMLElement>('.task-card[data-drag-task]');
    if (
      !card ||
      !root.contains(card) ||
      pointer.button !== 0 ||
      pointer.ctrlKey ||
      pointer.metaKey ||
      pointer.altKey
    )
      return;
    if (
      !begin(card, {
        pointerId: pointer.pointerId,
        x: pointer.clientX,
        y: pointer.clientY,
        startX: pointer.clientX,
        startY: pointer.clientY,
      })
    )
      return;
    if (drag) drag.timer = viewport.setTimeout(activate, 180);
  });
  listen(
    document,
    'pointermove',
    (event) => {
      const pointer = event as PointerEvent;
      if (!drag || drag.pointerId !== pointer.pointerId) return;
      if (pointer.pointerType !== 'touch' && pointer.buttons === 0) {
        finish();
        return;
      }
      drag.x = pointer.clientX;
      drag.y = pointer.clientY;
      if (
        !drag.active &&
        Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 6
      )
        activate();
      if (!drag?.active) return;
      event.preventDefault();
      positionCard();
      updatePointerTarget();
    },
    { passive: false },
  );
  listen(document, 'pointerup', (event) => {
    const pointer = event as PointerEvent;
    if (!drag || drag.pointerId !== pointer.pointerId) return;
    if (drag.active) {
      drag.x = pointer.clientX;
      drag.y = pointer.clientY;
      positionCard();
      updatePointerTarget();
    }
    finish(Boolean(drag.active));
  });
  for (const name of ['pointercancel', 'lostpointercapture'])
    listen(document, name, (event) => {
      const pointer = event as PointerEvent;
      if (!drag || drag.pointerId !== pointer.pointerId) return;
      if (
        name === 'lostpointercapture' &&
        drag.card.hasPointerCapture?.(pointer.pointerId)
      )
        return;
      finish();
    });
  listen(
    document,
    'click',
    (event) => {
      if (!swallowClick || (event as MouseEvent).detail === 0) return;
      swallowClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  listen(document, 'dragstart', (event) => {
    if (
      (event.target instanceof Element ? event.target : null)?.closest(
        '.card-drag-handle',
      )
    )
      event.preventDefault();
  });
  listen(document, 'contextmenu', (event) => {
    if (drag?.active) event.preventDefault();
    else if (drag) finish();
  });
  listen(document, 'keydown', (event) => {
    const keyboard = event as KeyboardEvent;
    if (drag && ['Escape', 'Tab'].includes(keyboard.key)) {
      if (keyboard.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      finish();
      return;
    }
    const handle = (
      event.target instanceof Element ? event.target : null
    )?.closest<HTMLElement>('.card-drag-handle');
    const card = handle?.closest<HTMLElement>('.task-card[data-drag-task]');
    if (
      !card ||
      (!root.contains(card) && drag?.card !== card) ||
      handle !== event.target ||
      keyboard.repeat ||
      keyboard.ctrlKey ||
      keyboard.metaKey ||
      keyboard.altKey
    )
      return;
    if ([' ', 'Enter'].includes(keyboard.key)) {
      event.preventDefault();
      if (drag?.pointerId !== undefined) return;
      if (drag) finish(true);
      else if (begin(card)) activate();
    } else if (
      drag &&
      drag.pointerId === undefined &&
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(keyboard.key)
    ) {
      event.preventDefault();
      const available = lanes();
      if (available.length < 2) return;
      const current = available.indexOf(drag.target || drag.sourceLane!);
      const step = ['ArrowLeft', 'ArrowUp'].includes(keyboard.key) ? -1 : 1;
      let next = (current + step + available.length) % available.length;
      if (laneId(available[next]) === drag.entry.lane)
        next = (next + step + available.length) % available.length;
      const lane = available[next];
      target(lane);
      lane.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const rect = lane.getBoundingClientRect();
      const width = drag.card.getBoundingClientRect().width;
      drag.card.style.left = `${Math.max(8, Math.min(rect.left + 12, viewport.innerWidth - width - 8))}px`;
      drag.card.style.top = `${Math.max(8, rect.top + 85)}px`;
    }
  });
  listen(viewport, 'blur', () => finish());
  listen(document, 'visibilitychange', () => {
    if (document.hidden) finish();
  });
  return {
    get active() {
      return Boolean(drag?.active);
    },
    cancel: () => finish(),
    destroy() {
      finish(false, false);
      cleanups.forEach((cleanup) => cleanup());
      swallowClick = false;
    },
  };
}

export function useCardDrag(
  rootRef: RefObject<HTMLElement | null>,
  options: Omit<DragOptions, 'getEntry'> & { entries: readonly TaskEntry[] },
) {
  const latest = useRef(options);
  latest.current = options;
  const controller = useRef<ReturnType<typeof createCardDrag> | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    controller.current = createCardDrag(root, {
      getEntry: (key) =>
        latest.current.entries.find(
          (entry) => `${entry.kind}:${entry.task.id}` === key,
        ),
      canDrag: (entry) => latest.current.canDrag(entry),
      move: (entry, lane) => latest.current.move(entry, lane),
      announce: (message) => latest.current.announce(message),
      onActiveChange: (key) => latest.current.onActiveChange(key),
    });
    return () => {
      controller.current?.destroy();
      controller.current = null;
    };
  }, [rootRef]);
  return { cancel: useCallback(() => controller.current?.cancel(), []) };
}
