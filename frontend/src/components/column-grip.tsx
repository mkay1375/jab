import { ArrowLeft, ArrowRight, GripVertical, Plus } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover.tsx';
import './column-grip.css';

interface GripProps {
  id: string;
  name: string;
  count: number;
  index: number;
  onMove: (index: number) => void;
  onInsert: () => void;
}

// Keep the original geometry through the gesture. Reading the moving siblings
// for hit-testing would change the target underneath a stationary pointer.
function startReorder(
  handle: HTMLElement,
  { name, index, count, onMove }: GripProps,
  announce: (message: string) => void,
  pointer?: PointerEvent,
) {
  const root = handle.closest<HTMLElement>('.board');
  if (!root || root.classList.contains('card-dragging')) return;
  const board = root;
  const taskColumns = () =>
    board.querySelectorAll<HTMLElement>(':scope > .lane:not(#lane-todo)');
  const nodes = [...taskColumns()];
  if (nodes.length !== count || !nodes[index]?.contains(handle)) return;
  const scroll = board.scrollLeft;
  const bounds = board.getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(board).columnGap) || 0;
  const offset = scroll - bounds.left;
  const items = nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    const grip = node
      .querySelector('.column-drag-handle')!
      .getBoundingClientRect();
    return {
      node,
      left: rect.left + offset,
      width: rect.width,
      center: grip.left + grip.width / 2 + offset,
    };
  });
  const source = items[index];
  const slot = document.createElement('div');
  slot.className = 'column-slot';
  slot.style.width = source.width + 'px';
  slot.setAttribute('aria-hidden', 'true');
  const controller = new AbortController();
  const signal = controller.signal;
  let frame = 0;
  let active = false;
  let target = index;
  let outside = false;
  let x = 0;

  function preview(next: number) {
    target = next;
    const order = items.slice();
    order.splice(index, 1);
    order.splice(next, 0, source);
    let left = items[0].left;
    for (const entry of order) {
      if (entry === source) slot.style.left = left + 'px';
      if (entry !== source || !pointer)
        entry.node.style.transform =
          'translateX(' + (left - entry.left) + 'px)';
      left += entry.width + gap;
    }
    const label = name + ' · ' + (target + 1) + ' of ' + count;
    announce(
      outside
        ? 'Release to cancel'
        : label +
            (pointer
              ? ' · Esc to cancel'
              : ' · ← → to move · Enter to drop · Esc to cancel'),
    );
    if (!pointer) {
      const rect = slot.getBoundingClientRect();
      if (rect.left < bounds.left || rect.right > bounds.right)
        board.scrollLeft += rect.left - bounds.left - 3;
    }
  }

  function activate() {
    active = true;
    board.classList.add('reordering');
    board.append(slot);
    source.node.classList.add('column-lift');
    if (pointer) document.body.classList.add('column-grabbing');
    else source.node.classList.add('keyboard-lift');
    preview(index);
  }

  function finish(drop = false) {
    if (signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    if (pointer && handle.hasPointerCapture(pointer.pointerId))
      handle.releasePointerCapture(pointer.pointerId);
    if (!active) return;
    slot.remove();
    document.body.classList.remove('column-grabbing');
    board.classList.remove('reordering');
    source.node.classList.remove('column-lift', 'keyboard-lift');
    for (const item of items) item.node.style.removeProperty('transform');
    announce('');
    if (
      drop &&
      !outside &&
      target !== index &&
      items.every(({ node }, i) => taskColumns()[i] === node)
    )
      onMove(target);
    else board.scrollLeft = scroll;
  }

  const cancel = () => finish();
  function track() {
    if (!pointer) return;
    const cursor = x - bounds.left + board.scrollLeft;
    const last = items[items.length - 1];
    const left = Math.max(
      items[0].left,
      Math.min(
        last.left + last.width - source.width,
        source.left + (x - pointer.clientX) + board.scrollLeft - scroll,
      ),
    );
    source.node.style.transform = 'translateX(' + (left - source.left) + 'px)';
    const next = outside
      ? index
      : items.reduce(
          (best, item, i) =>
            Math.abs(item.center - cursor) <
            Math.abs(items[best].center - cursor)
              ? i
              : best,
          0,
        );
    if (next !== target) preview(next);
  }
  function scrollAtEdge() {
    const speed =
      x < bounds.left + 44
        ? Math.max(-16, (x - bounds.left - 44) * 0.4)
        : Math.min(16, Math.max(0, (x - bounds.right + 44) * 0.4));
    if (speed && !outside) {
      board.scrollLeft += speed;
      track();
    }
    frame = requestAnimationFrame(scrollAtEdge);
  }
  if (pointer) {
    handle.setPointerCapture(pointer.pointerId);
    handle.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerId !== pointer.pointerId) return;
        x = event.clientX;
        if (!active) {
          if (
            Math.hypot(x - pointer.clientX, event.clientY - pointer.clientY) < 5
          )
            return;
          activate();
          frame = requestAnimationFrame(scrollAtEdge);
        }
        const leave =
          event.clientY < bounds.top - 42 ||
          event.clientY > bounds.bottom + 32 ||
          x < bounds.left - 48 ||
          x > bounds.right + 48;
        if (leave !== outside) {
          outside = leave;
          preview(index);
        }
        track();
      },
      { signal },
    );
    handle.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerId === pointer.pointerId) finish(true);
      },
      { signal },
    );
    handle.addEventListener('lostpointercapture', cancel, { signal });
    handle.addEventListener('pointercancel', cancel, { signal });
  } else {
    activate();
    handle.addEventListener('blur', cancel, { signal });
  }
  window.addEventListener('resize', cancel, { signal });
  window.addEventListener('blur', cancel, { signal });
  document.addEventListener('pointerdown', cancel, { signal, capture: true });
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab') return cancel();
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return cancel();
      if (pointer) return;
      if (event.key === ' ' || event.key === 'Enter') {
        if (!event.repeat) finish(true);
      } else if (event.key === 'ArrowLeft' && target > 0) preview(target - 1);
      else if (event.key === 'ArrowRight' && target < count - 1)
        preview(target + 1);
      else if (event.key === 'Home') preview(0);
      else if (event.key === 'End') preview(count - 1);
    },
    { signal, capture: true },
  );
  return { cancel, signal };
}

export function ColumnGrip(props: GripProps) {
  const { id, name, index, count, onMove, onInsert } = props;
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const cancel = useRef<(() => void) | undefined>(undefined);
  const dragged = useRef(false);
  const help = useId();
  useLayoutEffect(() => () => cancel.current?.(), [id, index, count]);
  function begin(handle: HTMLElement, event?: PointerEvent) {
    cancel.current?.();
    dragged.current = false;
    const session = startReorder(
      handle,
      props,
      (value) => {
        if (value) {
          if (event) dragged.current = true;
          setOpen(false);
        }
        setMessage(value);
      },
      event,
    );
    cancel.current = session?.cancel;
    session?.signal.addEventListener('abort', () => {
      cancel.current = undefined;
    });
  }
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => setOpen(next && !dragged.current)}
      >
        <PopoverTrigger
          className="column-drag-handle"
          aria-label={'Move column · ' + name}
          aria-describedby={help}
          aria-pressed={!!message}
          title="Drag to move or click for column options"
          onPointerDown={(event) => {
            if (event.isPrimary && event.button === 0)
              begin(event.currentTarget, event.nativeEvent);
          }}
          onKeyDownCapture={(event) => {
            if (event.key === ' ' || event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) begin(event.currentTarget);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              dragged.current = false;
              setOpen(true);
            }
          }}
        >
          <GripVertical size={17} strokeWidth={2.5} aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent
          className="column-position-menu"
          aria-label={'Position of ' + name}
        >
          <p>{name}</p>
          <button
            type="button"
            disabled={index === 0}
            onClick={() => {
              setOpen(false);
              onMove(index - 1);
            }}
          >
            <ArrowLeft size={15} />
            Move left
          </button>
          <button
            type="button"
            disabled={index === count - 1}
            onClick={() => {
              setOpen(false);
              onMove(index + 1);
            }}
          >
            <ArrowRight size={15} />
            Move right
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onInsert();
            }}
          >
            <Plus size={15} />
            Add column to the right
          </button>
        </PopoverContent>
      </Popover>
      <span className="sr-only" id={help}>
        Drag to reposition. Press Space to pick up, use the left and right
        arrows, then Space to drop. Escape cancels. Down arrow opens options.
      </span>
      {createPortal(
        <span
          className={message ? 'column-drag-message' : 'sr-only'}
          role="status"
        >
          {message}
        </span>,
        document.body,
      )}
    </>
  );
}
