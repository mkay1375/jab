export type WheelMode = 'auto' | 'pan' | 'zoom';
export type CameraAction =
  'in' | 'out' | 'reset' | 'fit' | 'focus' | 'help' | 'map';
export interface CameraLayout {
  w: number;
  h: number;
  mobile: boolean;
  /** A root project key, or null for the shared project overview. */
  group: string | null;
  focus: string;
  page: number;
}

interface CameraOptions extends CameraLayout {
  wheel: WheelMode;
  help: () => void;
  toggleMap: () => void;
}

interface Point {
  x: number;
  y: number;
}

const limit = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));
const maxZoom = 3;
const midpoint = (a: Point, b: Point) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const control =
  '.graph-tools,.screen,.overview,.fixed-head,.mobile-tree .level button,.trail,dialog';
const blocked = () =>
  document.querySelector(
    'dialog[open],.rail.open,#display-settings[open],#status-trigger[aria-expanded=true],[data-slot=popover-content],[data-slot=dialog-content]',
  );

// Changes to the camera stay out of React so a pinch or drag doesn't rebuild
// the task tree. Coordinates are CSS pixels from the top left of the canvas.
export function createGraphCamera(el: HTMLElement, toolbar: HTMLElement) {
  const events = new AbortController();
  const { signal } = events;
  const percent = toolbar.querySelector<HTMLButtonElement>('.percentage')!;
  const minus = toolbar.querySelector<HTMLButtonElement>('[data-zoom="out"]')!;
  const plus = toolbar.querySelector<HTMLButtonElement>('[data-zoom="in"]')!;
  let options: CameraOptions;
  let scene: HTMLElement;
  let mapWindow: SVGRectElement | null;
  let head: HTMLElement | null;
  let width = 0,
    height = 0,
    worldW = 0,
    worldH = 0,
    header = 0,
    footer = 0,
    home = 1,
    fit = 1,
    lower = 0,
    upper = 0;
  let minZoom = 0.25;
  let x = 0,
    y = 0,
    z = 1,
    pristine = true,
    hand = false,
    drag = false,
    ignoreClick = false;
  let lastScroll = 0,
    scrollKind: 'pan' | 'zoom' | undefined,
    safariScale: number | null = null;
  let mapDrag: (Point & { id: number; origin: Point; moved: boolean }) | null =
    null;
  const points = new Map<number, Point & { start: Point }>();

  function point(e: Pick<MouseEvent, 'clientX' | 'clientY'>) {
    const bounds = el.getBoundingClientRect();
    return {
      x: e.clientX - bounds.left - el.clientLeft,
      y: e.clientY - bounds.top - el.clientTop,
    };
  }
  const center = () => ({ x: width / 2, y: (height + header - footer) / 2 });
  const toWorld = (p: Point) => ({ x: (p.x - x) / z, y: (p.y - y) / z });
  function paint(nx: number, ny: number, nz = z, initial = false) {
    pristine = initial;
    z = limit(nz, minZoom, maxZoom);
    const sw = worldW * z,
      sh = worldH * z;
    const available = height - header - footer;
    if (options.mobile) {
      x = sw <= width ? (width - sw) / 2 : limit(nx, width - sw, 0);
      y =
        sh <= available
          ? initial
            ? 0
            : (available - sh) / 2
          : limit(ny, available - sh, 0);
    } else {
      // Keep at least part of the tree reachable even after a large scroll.
      const guardX = Math.min(width * 0.35, sw * 0.36, Math.max(80, sw * 0.2));
      const guardY = Math.min(available * 0.32, (upper - lower) * z * 0.4, 78);
      x = limit(nx, guardX - sw, width - guardX);
      y = limit(
        ny,
        header + guardY - upper * z,
        height - footer - guardY - lower * z,
      );
    }
    scene.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    const spacing = 18 * z * (z < 0.48 ? 3 : z < 0.8 ? 2 : 1);
    el.style.backgroundSize = `${spacing}px ${spacing}px`;
    el.style.backgroundPosition = `${x + 4}px ${y + 4}px`;
    head?.classList.toggle('over', !initial);
    const value = z < 0.01 ? '<1%' : Math.round(z * 100) + '%';
    if (percent.textContent !== value) percent.textContent = value;
    minus.disabled = z <= minZoom;
    plus.disabled = z >= maxZoom;
    if (mapWindow) {
      mapWindow.setAttribute('x', String(-x / z));
      mapWindow.setAttribute('y', String((header - y) / z));
      mapWindow.setAttribute('width', String(width / z));
      mapWindow.setAttribute('height', String(available / z));
    }
  }

  function restore(mode: 'home' | 'fit' | 'reset' = 'home') {
    let target = mode === 'reset' ? 1 : home;
    if (!options.mobile && options.group === null) {
      // Start at the top at a readable scale. Fit can shrink the entire
      // graph into the area between the headings and fixed controls.
      if (mode === 'fit') target = fit;
      paint(
        (width - worldW * target) / 2,
        target <= fit
          ? center().y - ((upper + lower) * target) / 2
          : header + 10 - lower * target,
        target,
        mode === 'home',
      );
      return;
    }
    if (mode === 'fit' && options.mobile)
      target = limit(
        Math.min(home, (height - footer) / worldH),
        minZoom,
        maxZoom,
      );
    paint(
      (width - worldW * target) / 2,
      options.mobile ? 0 : (height - worldH * target) / 2,
      target,
      mode !== 'reset' && target === home,
    );
  }
  function moveBy(dx: number, dy: number) {
    paint(x + dx, y + dy);
  }
  function zoomAt(value: number, p = center(), next = p) {
    const target = limit(value, minZoom, maxZoom);
    const anchor = toWorld(p);
    paint(next.x - anchor.x * target, next.y - anchor.y * target, target);
  }
  function locate(node: Element | null, focus = false) {
    if (!node) return;
    const b = node.getBoundingClientRect();
    if (!b.width || !b.height) return;
    const at = point({
      clientX: b.left + b.width / 2,
      clientY: b.top + b.height / 2,
    });
    const mid = center(),
      safeWidth = width - 24,
      safeHeight = height - header - footer - 24;
    if (focus) {
      const target = options.mobile
        ? 1
        : Math.min(
            (width * 0.69 * z) / b.width,
            (safeHeight * z) / b.height,
            1.8,
          );
      zoomAt(target, at, mid);
      return;
    }
    const overflow = (size: number, room: number, delta: number) =>
      size > room
        ? -delta
        : limit(delta, (size - room) / 2, (room - size) / 2) - delta;
    const dx = overflow(b.width, safeWidth, at.x - mid.x);
    const dy = overflow(b.height, safeHeight, at.y - mid.y);
    if (Math.abs(dx) + Math.abs(dy) > 0.5) moveBy(dx, dy);
  }

  // Re-read geometry on React commits, including live task changes. Keep the
  // same world point centered when switching sidebar or full screen layout.
  function layout(next: CameraOptions) {
    const before = options;
    const newScene = el.querySelector<HTMLElement>('.scene,.mobile-tree');
    if (!newScene) return;
    const changed = newScene !== scene;
    const oldCenter = worldW && worldH && toWorld(center());
    const lastW = worldW,
      lastH = worldH;
    options = next;
    scene = newScene;
    width = el.clientWidth;
    height = el.clientHeight;
    worldW = scene.offsetWidth;
    worldH = scene.offsetHeight;
    if (!width || !height || !worldW || !worldH) return;
    head = el.querySelector('.fixed-head');
    header = head?.getBoundingClientRect().height || 0;
    footer = height - toolbar.offsetTop + 8;
    mapWindow = el.querySelector('.map-window');
    home = Math.min(1, width / worldW, next.mobile ? 1 : height / worldH);
    const cards = [...scene.querySelectorAll<HTMLElement>('.node,.origin')];
    if (!cards.length) return;
    lower = next.mobile
      ? 0
      : Math.min(...cards.map((n) => n.offsetTop - n.offsetHeight / 2));
    upper = next.mobile
      ? worldH
      : Math.max(...cards.map((n) => n.offsetTop + n.offsetHeight / 2));
    minZoom = 0.25;
    if (next.group === null) {
      fit = Math.min(
        1,
        width / worldW,
        Math.max(1, height - header - footer - 20) / (upper - lower),
      );
      minZoom = Math.min(minZoom, fit);
      if (!next.mobile) home = Math.min(1, width / worldW, Math.max(0.8, fit));
    }
    const resized =
      lastW !== worldW ||
      lastH !== worldH ||
      before?.w !== next.w ||
      before?.h !== next.h;
    if (
      changed ||
      !oldCenter ||
      before?.group !== next.group ||
      (next.group === null && before?.page !== next.page)
    ) {
      cancel();
      restore();
      if (next.mobile) locate(scene.querySelector('.located'));
      if (before && next.group === null && before.group !== null)
        locate(scene.querySelector('.selected'));
      return;
    }
    if (pristine) restore();
    else if (resized && !next.mobile) {
      const mid = center();
      paint(
        mid.x - ((oldCenter.x * worldW) / lastW) * z,
        mid.y - ((oldCenter.y * worldH) / lastH) * z,
      );
    } else paint(x, y);
    if (before.focus !== next.focus) locate(scene.querySelector('.selected'));
    else if (before.page !== next.page && !pristine)
      locate(scene.querySelector('.child'));
  }

  function action(name: CameraAction) {
    if (!worldW || !worldH) return;
    switch (name) {
      case 'fit':
      case 'reset':
        restore(name);
        break;
      case 'in':
        zoomAt(Math.round((z + 0.1) * 100) / 100);
        break;
      case 'out':
        zoomAt(Math.round((z - 0.1) * 100) / 100);
        break;
      case 'focus':
        locate(scene.querySelector('.selected'), true);
        break;
      case 'help':
        options.help();
        break;
      case 'map':
        if (!options.mobile) options.toggleMap();
        break;
    }
  }

  function wheel(e: WheelEvent) {
    if (
      !(e.target instanceof Element) ||
      e.target.closest('.graph-tools,.screen,.overview,dialog') ||
      blocked()
    )
      return;
    e.preventDefault();
    if (safariScale !== null || points.size > 1) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
    let dx = e.deltaX * unit,
      dy = e.deltaY * unit;
    const pinch = e.ctrlKey || e.metaKey;
    if (!dx && !dy) return;
    // Pixel-mode wheels and trackpads share WheelEvent. Lock the detected
    // intent for a scroll burst. The guide exposes an explicit override.
    if (!pinch) {
      const now = performance.now();
      if (!scrollKind || now - lastScroll > 180 || dx || e.deltaMode) {
        const smooth =
          !e.deltaMode && (Math.abs(dy) < 48 || !Number.isInteger(dy));
        scrollKind = dx || smooth ? 'pan' : 'zoom';
      }
      lastScroll = now;
    }
    const pan =
      options.wheel === 'auto' ? scrollKind === 'pan' : options.wheel === 'pan';
    if (!pinch && (e.shiftKey || dx || pan)) {
      if (e.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      moveBy(-dx, -dy);
    } else
      zoomAt(
        z * Math.exp(-limit(dy * (pinch ? 0.01 : 0.002), -0.52, 0.52)),
        point(e),
      );
  }

  function dragging(on: boolean) {
    drag = on;
    el.classList.toggle('dragging', on);
  }
  function cancel() {
    points.clear();
    mapDrag = null;
    safariScale = null;
    hand = false;
    el.classList.remove('hand');
    dragging(false);
  }
  function down(e: PointerEvent) {
    if (
      !(e.target instanceof Element) ||
      (e.button !== 0 && e.button !== 1) ||
      mapDrag
    )
      return;
    if (points.size === 0) ignoreClick = false;
    if (e.target.closest('.overview') && !points.size) {
      e.preventDefault();
      mapDrag = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        origin: toWorld(center()),
        moved: false,
      };
      if (e.isTrusted) el.setPointerCapture(e.pointerId);
      return;
    }
    if (e.target.closest(control) || points.size >= 2) return;
    if (e.button === 1 || hand) {
      e.preventDefault();
      el.focus({ preventScroll: true });
    }
    const p = point(e);
    points.set(e.pointerId, { ...p, start: p });
    if (points.size === 2 || hand || e.button === 1) {
      ignoreClick = true;
      dragging(true);
      if (e.isTrusted) for (const id of points.keys()) el.setPointerCapture(id);
    } else if (!e.target.closest('button')) el.focus({ preventScroll: true });
  }
  function moveMap(e: PointerEvent, click = false) {
    const matrix = el
      .querySelector<SVGSVGElement>('.overview svg')
      ?.getScreenCTM();
    if (!matrix || !mapDrag) return;
    const inverse = matrix.inverse();
    const pos = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse);
    const mid = center();
    if (!click) {
      const start = new DOMPoint(mapDrag.x, mapDrag.y).matrixTransform(inverse);
      pos.x += mapDrag.origin.x - start.x;
      pos.y += mapDrag.origin.y - start.y;
      mapDrag.moved = true;
    }
    paint(mid.x - pos.x * z, mid.y - pos.y * z);
  }
  function move(e: PointerEvent) {
    if (e.pointerId === mapDrag?.id) {
      moveMap(e);
      return;
    }
    const old = points.get(e.pointerId);
    if (!old) return;
    const p = point(e);
    if (!drag && distance(old.start, p) < (e.pointerType === 'touch' ? 7 : 4))
      return;
    if (!drag) {
      if (e.isTrusted) el.setPointerCapture(e.pointerId);
      dragging(true);
      ignoreClick = true;
    }
    const other =
      points.size > 1 ? [...points.values()].find((pt) => pt !== old) : null;
    if (other) {
      zoomAt(
        (z * distance(p, other)) / Math.max(1, distance(old, other)),
        midpoint(old, other),
        midpoint(p, other),
      );
    } else moveBy(p.x - old.x, p.y - old.y);
    points.set(e.pointerId, { ...p, start: old.start });
  }
  function end(e: PointerEvent) {
    if (e.pointerId === mapDrag?.id) {
      if (!mapDrag.moved && e.type === 'pointerup') moveMap(e, true);
      mapDrag = null;
    }
    if (points.delete(e.pointerId) && !points.size) dragging(false);
  }
  const commands: Record<string, CameraAction> = {
    '+': 'in',
    '=': 'in',
    '-': 'out',
    _: 'out',
    '0': 'fit',
    '1': 'reset',
    f: 'focus',
    m: 'map',
    '?': 'help',
    home: 'fit',
  };
  function key(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      !el.offsetWidth ||
      blocked()
    )
      return;
    const target = e.target;
    if (target instanceof Element) {
      if (target.closest('input,textarea,select,[contenteditable=true]'))
        return;
      if (
        !el.contains(target) &&
        target !== document.body &&
        !target.closest('.view-tab[aria-pressed=true]')
      )
        return;
    }
    if (e.code === 'Space') {
      hand = true;
      el.classList.add('hand');
      if (!(target instanceof Element && target.closest('button')))
        e.preventDefault();
      return;
    }
    const command = commands[e.key.toLowerCase()];
    if (command) {
      e.preventDefault();
      if (!e.repeat || command === 'in' || command === 'out') action(command);
      return;
    }
    const step = e.shiftKey ? 160 : 48;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowDown: [0, -step],
      ArrowUp: [0, step],
    };
    const vector = arrows[e.key];
    if (vector) {
      e.preventDefault();
      moveBy(...vector);
    }
  }
  el.addEventListener('wheel', wheel, { passive: false, signal });
  el.addEventListener('pointerdown', down, { signal });
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', end, { signal });
  window.addEventListener('pointercancel', end, { signal });
  el.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e.target === el) end(e);
    },
    { signal },
  );
  window.addEventListener('blur', cancel, { signal });
  el.addEventListener(
    'click',
    (e) => {
      if (ignoreClick && e.detail > 0) {
        e.preventDefault();
        e.stopPropagation();
        ignoreClick = false;
      }
    },
    { capture: true, signal },
  );
  el.addEventListener(
    'dblclick',
    (e) => {
      if (
        !(e.target instanceof Element) ||
        e.target.closest('button,' + control) ||
        ignoreClick
      )
        return;
      e.preventDefault();
      zoomAt(z * (e.shiftKey ? 1 / 1.5 : 1.5), point(e));
    },
    { signal },
  );
  el.addEventListener(
    'focusin',
    (e) => {
      if (
        e.target instanceof Element &&
        !points.size &&
        !drag &&
        scene?.contains(e.target) &&
        e.target.matches(':focus-visible')
      )
        locate(e.target.closest('.node,.root-card') || e.target);
    },
    { signal },
  );
  window.addEventListener('keydown', key, { signal });
  window.addEventListener(
    'keyup',
    (e) => {
      if (e.code === 'Space' && hand) {
        hand = false;
        el.classList.remove('hand');
        if (ignoreClick || e.target === el) e.preventDefault();
      }
    },
    { signal },
  );
  // Safari exposes macOS trackpad pinch through non-standard GestureEvents.
  function gesture(event: Event) {
    if (event.type === 'gestureend') {
      safariScale = null;
      return;
    }
    if (blocked()) return;
    event.preventDefault();
    const e = event as MouseEvent & { scale: number };
    if (points.size > 1 || !e.scale) return;
    if (event.type === 'gesturestart') {
      safariScale = e.scale;
      return;
    }
    if (safariScale)
      zoomAt(
        (z * e.scale) / safariScale,
        e.clientX || e.clientY ? point(e) : center(),
      );
    safariScale = e.scale;
  }
  for (const name of ['gesturestart', 'gesturechange', 'gestureend'])
    el.addEventListener(name, gesture, { passive: false, signal });
  return {
    el,
    layout,
    action,
    destroy() {
      events.abort();
      cancel();
    },
  };
}
