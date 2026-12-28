import { afterEach, expect, it, vi } from 'vitest';
import { createCardDrag } from './card-drag.ts';
import type { TaskEntry } from './types.ts';

const controllers: ReturnType<typeof createCardDrag>[] = [];
afterEach(() => {
  controllers.forEach((controller) => controller.destroy());
  controllers.length = 0;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function fixture() {
  vi.useFakeTimers();
  const root = document.createElement('div');
  const lanes = ['open', 'later', 'resolved'].map((id, index) => {
    const lane = document.createElement('section');
    lane.id = `lane-${id}`;
    lane.className = 'lane';
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({
      left: index * 350,
      top: 10,
      width: 330,
      height: 600,
      right: index * 350 + 330,
    } as DOMRect);
    lane.scrollIntoView = vi.fn();
    root.append(lane);
    return lane;
  });
  const list = document.createElement('ul');
  lanes[0].append(list);
  const card = document.createElement('li');
  card.className = 'task-card';
  card.dataset.dragTask = 'chat:demo';
  const handle = document.createElement('button');
  handle.className = 'card-drag-handle';
  card.append(handle);
  list.append(card);
  document.body.append(root);
  const captures = new Set<number>();
  card.setPointerCapture = vi.fn((id: number) => {
    captures.add(id);
  });
  card.hasPointerCapture = (id) => captures.has(id);
  card.releasePointerCapture = (id) => {
    captures.delete(id);
  };
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 100,
    width: 300,
    height: 160,
  } as DOMRect);
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  let hit: HTMLElement | null = lanes[0];
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => hit,
  });
  let entry: TaskEntry | undefined = {
    kind: 'chat',
    lane: 'open',
    status: { kind: 'open', icon: 'pr', label: 'PR open' },
    task: { id: 'demo', instanceId: 'demo', title: 'Review example' },
  };
  const move = vi.fn();
  const announce = vi.fn();
  const active = vi.fn();
  const controller = createCardDrag(root, {
    getEntry: () => entry,
    canDrag: () => true,
    move,
    onActiveChange: active,
    announce,
  });
  controllers.push(controller);
  const pointer = (
    type: string,
    target: HTMLElement = handle,
    values: {
      pointerId?: number;
      buttons?: number;
      clientX?: number;
      pointerType?: string;
    } = {},
  ) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: values.buttons ?? 1,
      clientX: values.clientX ?? 130,
      clientY: 170,
    });
    Object.defineProperties(event, {
      pointerId: { value: values.pointerId ?? 1 },
      isPrimary: { value: true },
      pointerType: { value: values.pointerType ?? 'mouse' },
    });
    target.dispatchEvent(event);
    return event;
  };
  const key = (key: string) =>
    handle.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }),
    );
  return {
    root,
    lanes,
    list,
    card,
    handle,
    captures,
    move,
    active,
    announce,
    controller,
    pointer,
    key,
    hit: (lane: HTMLElement | null) => {
      hit = lane;
    },
    stale: () => {
      entry = undefined;
    },
  };
}
it('lifts the original card, drops into a collapsed lane and consumes the release click', async () => {
  const f = fixture();
  f.lanes[1].classList.add('column-collapsed');
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  expect(f.card.parentElement).toBe(document.body);
  expect(f.list.firstElementChild?.className).toBe('card-drag-placeholder');
  f.hit(f.lanes[1]);
  f.pointer('pointermove', f.handle, { clientX: 500 });
  f.pointer('pointerup', f.handle, { clientX: 500 });
  expect(f.move).toHaveBeenCalledWith(
    expect.objectContaining({ lane: 'open' }),
    'later',
  );
  expect(f.card.parentElement).toBe(f.list);
  expect(f.captures.size).toBe(0);
  expect(document.activeElement).toBe(f.handle);
  const click = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    detail: 1,
  });
  f.handle.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
});
it('restores a held card before unmount and removes every listener', async () => {
  const f = fixture();
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  f.controller.destroy();
  expect(f.card.parentElement).toBe(f.list);
  expect(f.card.style.position).toBe('');
  expect(f.root.classList.contains('card-dragging')).toBe(false);
  expect(
    document.documentElement.classList.contains('whole-card-dragging'),
  ).toBe(false);
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  expect(f.controller.active).toBe(false);
  expect(f.active.mock.calls).toEqual([['chat:demo'], [undefined]]);
});
it('supports keyboard pickup and cancellation, and ignores unavailable destinations', () => {
  const f = fixture();
  f.key('Enter');
  f.key('ArrowRight');
  f.key('Enter');
  expect(f.move).toHaveBeenCalledTimes(1);
  f.key(' ');
  f.key('ArrowRight');
  f.key('Escape');
  expect(f.move).toHaveBeenCalledTimes(1);
  expect(f.card.parentElement).toBe(f.list);
  f.key('Enter');
  f.key('ArrowRight');
  f.stale();
  f.key('Enter');
  expect(f.move).toHaveBeenCalledTimes(1);
});
it('recovers missed releases and failed capture without saving a move', async () => {
  const f = fixture();
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  f.hit(f.lanes[1]);
  f.pointer('pointermove', f.handle, { buttons: 0, clientX: 500 });
  expect(f.controller.active).toBe(false);
  expect(f.move).not.toHaveBeenCalled();
  f.card.setPointerCapture = () => {
    throw new Error('Already released');
  };
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  expect(f.card.parentElement).toBe(f.list);
  expect(f.controller.active).toBe(false);
});
it('does not arm from card content or let another pointer move a held card', async () => {
  const f = fixture();
  f.pointer('pointerdown', f.card);
  await vi.advanceTimersByTimeAsync(180);
  expect(f.controller.active).toBe(false);
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  f.hit(f.lanes[1]);
  f.pointer('pointerup', f.handle, { pointerId: 2, clientX: 500 });
  expect(f.controller.active).toBe(true);
  window.dispatchEvent(new Event('blur'));
  expect(f.card.parentElement).toBe(f.list);
  expect(f.move).not.toHaveBeenCalled();
});

it('ignores delegated non-element targets and announces drag-start cleanup before lifting', async () => {
  const f = fixture();
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'k', metaKey: true }),
  );
  expect(f.controller.active).toBe(false);
  let originalParent: Element | null = null;
  const cleanup = () => {
    originalParent = f.card.parentElement;
  };
  document.addEventListener('board-card-drag-start', cleanup);
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  expect(originalParent).toBe(f.list);
  document.removeEventListener('board-card-drag-start', cleanup);
});

it('uses the rendered custom column name and order for keyboard drops', () => {
  const f = fixture();
  f.lanes[1].id = 'lane-custom-review';
  f.lanes[1].innerHTML = '<span class="column-name">In review</span>';
  f.key('Enter');
  f.key('ArrowRight');
  expect(f.announce).toHaveBeenLastCalledWith(
    'Move to In review. Press Enter to drop.',
  );
  f.key('Enter');
  expect(f.move).toHaveBeenCalledWith(
    expect.objectContaining({ lane: 'open' }),
    'custom-review',
  );
});

it('never accepts a task drop on the draft column', async () => {
  const f = fixture();
  const todo = document.createElement('section');
  todo.id = 'lane-todo';
  todo.className = 'lane';
  f.root.prepend(todo);
  f.pointer('pointerdown');
  await vi.advanceTimersByTimeAsync(180);
  f.hit(todo);
  f.pointer('pointermove');
  f.pointer('pointerup');
  expect(f.move).not.toHaveBeenCalled();
  expect(f.card.parentElement).toBe(f.list);
});
