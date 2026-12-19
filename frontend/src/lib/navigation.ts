import { preferenceStorage } from '../../../public/preferences.js';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

const breakpoint = '(max-width:760px)';
const sidebarKey = 'jab-sidebar';
const widthKey = 'jab-sidebar-width';

export function createSidebarResize(
  app: HTMLElement,
  rail: HTMLElement,
  handle: HTMLElement,
  viewport: Window = window,
  getStorage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = () =>
    preferenceStorage,
) {
  const style = app.ownerDocument.documentElement.style;
  const initialWidth = style.getPropertyValue('--sidebar-width');
  const min = 220;
  const max = () => Math.min(480, Math.floor(viewport.innerWidth * 0.4));
  const width = () => Math.round(rail.getBoundingClientRect().width);
  const enabled = () =>
    viewport.innerWidth > 760 && !app.classList.contains('sidebar-collapsed');
  const cleanups: (() => void)[] = [];
  let drag:
    { id: number; x: number; width: number; previous: string } | undefined;
  function listen(target: EventTarget, name: string, handler: EventListener) {
    target.addEventListener(name, handler);
    cleanups.push(() => target.removeEventListener(name, handler));
  }
  function announce() {
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max()));
    handle.setAttribute('aria-valuenow', String(width()));
  }
  function apply(value: number) {
    style.setProperty(
      '--sidebar-width',
      `${Math.max(min, Math.min(max(), value))}px`,
    );
    announce();
  }
  function save() {
    try {
      getStorage().setItem(widthKey, String(width()));
    } catch {
      /* Width still works without storage. */
    }
  }
  function finish(cancel = false) {
    if (!drag) return;
    const previous = drag;
    drag = undefined;
    app.classList.remove('sidebar-resizing');
    if (cancel) {
      if (previous.previous)
        style.setProperty('--sidebar-width', previous.previous);
      else style.removeProperty('--sidebar-width');
      announce();
    } else save();
    if (handle.hasPointerCapture?.(previous.id))
      handle.releasePointerCapture(previous.id);
  }
  try {
    const saved = Number(getStorage().getItem(widthKey));
    if (Number.isFinite(saved) && saved >= min && saved <= 480)
      style.setProperty('--sidebar-width', `${saved}px`);
  } catch {
    /* Width defaults to the current stylesheet. */
  }
  announce();
  listen(viewport, 'resize', announce);
  listen(handle, 'focus', announce);
  listen(handle, 'pointerdown', (event) => {
    const pointer = event as PointerEvent;
    if (!enabled() || pointer.button !== 0 || drag) return;
    pointer.preventDefault();
    drag = {
      id: pointer.pointerId,
      x: pointer.clientX,
      width: width(),
      previous: style.getPropertyValue('--sidebar-width'),
    };
    try {
      handle.setPointerCapture(pointer.pointerId);
    } catch {
      drag = undefined;
      return;
    }
    app.classList.add('sidebar-resizing');
  });
  listen(handle, 'pointermove', (event) => {
    const pointer = event as PointerEvent;
    if (drag?.id === pointer.pointerId)
      apply(drag.width + pointer.clientX - drag.x);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
    listen(handle, name, (event) => {
      if (drag?.id === (event as PointerEvent).pointerId)
        finish(name === 'pointercancel');
    });
  listen(handle, 'keydown', (event) => {
    const keyboard = event as KeyboardEvent;
    if (
      !enabled() ||
      !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(keyboard.key)
    )
      return;
    keyboard.preventDefault();
    apply(
      keyboard.key === 'Home'
        ? min
        : keyboard.key === 'End'
          ? max()
          : width() + (keyboard.key === 'ArrowRight' ? 10 : -10),
    );
    save();
  });
  listen(handle, 'dblclick', () => {
    if (!enabled()) return;
    style.removeProperty('--sidebar-width');
    try {
      getStorage().removeItem(widthKey);
    } catch {
      /* Browser storage is optional. */
    }
    announce();
  });
  listen(viewport, 'blur', () => finish(true));
  return {
    announce,
    destroy() {
      finish(true);
      cleanups.forEach((cleanup) => cleanup());
      if (initialWidth) style.setProperty('--sidebar-width', initialWidth);
      else style.removeProperty('--sidebar-width');
    },
  };
}

export function useNavigation(
  rootRef: RefObject<HTMLElement | null>,
  railRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  resizeRef: RefObject<HTMLElement | null>,
) {
  const [mobile, setMobile] = useState(() => matchMedia(breakpoint).matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return preferenceStorage.getItem(sidebarKey) !== 'expanded';
    } catch {
      return true;
    }
  });
  const open = mobile ? mobileOpen : !collapsed;
  const current = useRef({ mobile, open, collapsed });
  current.current = { mobile, open, collapsed };
  const setOpen = useCallback((next: boolean) => {
    if (current.current.mobile) setMobileOpen(next);
    else {
      setCollapsed(!next);
      try {
        preferenceStorage.setItem(sidebarKey, next ? 'expanded' : 'collapsed');
      } catch {
        /* Keep navigation usable without storage. */
      }
    }
  }, []);
  const toggle = useCallback(() => setOpen(!current.current.open), [setOpen]);
  const close = useCallback(() => {
    if (current.current.mobile) setMobileOpen(false);
  }, []);
  const previous = useRef({ mobile, open: false, collapsed });
  const animationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const rail = railRef.current;
    const content = contentRef.current;
    if (!root || !rail || !content) return;
    if (
      !mobile &&
      previous.current.collapsed !== collapsed &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      clearTimeout(animationTimer.current);
      root.classList.add('sidebar-animating');
      animationTimer.current = setTimeout(
        () => root.classList.remove('sidebar-animating'),
        300,
      );
    }
    root.classList.toggle('sidebar-collapsed', collapsed);
    rail.classList.toggle('open', mobile && open);
    rail.inert = mobile && !open;
    content.inert = mobile && open;
    if (mobile && open) {
      rail.setAttribute('role', 'dialog');
      rail.setAttribute('aria-modal', 'true');
      if (!previous.current.mobile || !previous.current.open)
        (
          rail.querySelector<HTMLElement>('#go-to-project') ||
          rail.querySelector<HTMLElement>('button, a')
        )?.focus();
    } else {
      rail.removeAttribute('role');
      rail.removeAttribute('aria-modal');
      if (
        mobile &&
        previous.current.mobile &&
        previous.current.open &&
        !root.ownerDocument.querySelector('dialog[open]')
      ) {
        root.querySelector<HTMLElement>('#mobile-menu')?.focus();
      }
    }
    previous.current = { mobile, open, collapsed };
  }, [rootRef, railRef, contentRef, mobile, open, collapsed]);

  useLayoutEffect(() => {
    const media = matchMedia(breakpoint);
    const resize = () => {
      setMobile(media.matches);
      setMobileOpen(false);
    };
    media.addEventListener('change', resize);
    const document = rootRef.current?.ownerDocument || window.document;
    const keydown = (event: KeyboardEvent) => {
      if (!current.current.mobile || !current.current.open) return;
      const rail = railRef.current;
      if (!rail) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileOpen(false);
      } else if (event.key === 'Tab') {
        const controls = [
          ...rail.querySelectorAll<HTMLElement>(
            'a,button,input,textarea,select,[tabindex]',
          ),
        ].filter(
          (element) =>
            !element.hasAttribute('disabled') &&
            element.tabIndex >= 0 &&
            element.getClientRects().length,
        );
        if (!controls.length) {
          event.preventDefault();
          return;
        }
        if (event.shiftKey && document.activeElement === controls[0]) {
          event.preventDefault();
          controls.at(-1)?.focus();
        } else if (
          !event.shiftKey &&
          document.activeElement === controls.at(-1)
        ) {
          event.preventDefault();
          controls[0]?.focus();
        }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      media.removeEventListener('change', resize);
      document.removeEventListener('keydown', keydown);
      clearTimeout(animationTimer.current);
      rootRef.current?.classList.remove('sidebar-animating');
      if (railRef.current) {
        railRef.current.inert = false;
        railRef.current.classList.remove('open');
        railRef.current.removeAttribute('role');
        railRef.current.removeAttribute('aria-modal');
      }
      if (contentRef.current) contentRef.current.inert = false;
    };
  }, [rootRef, railRef, contentRef]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const rail = railRef.current;
    const handle = resizeRef.current;
    if (!root || !rail || !handle) return;
    const resize = createSidebarResize(root, rail, handle);
    return () => resize.destroy();
  }, [rootRef, railRef, resizeRef]);
  return { mobile, open, collapsed, setOpen, toggle, close };
}
