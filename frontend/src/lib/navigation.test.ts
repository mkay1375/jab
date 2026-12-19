import { preferenceStorage } from '../../../public/preferences.js';
import { resetTestPreferences } from '../test/preference-storage.ts';
import { act, createElement, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createSidebarResize, useNavigation } from './navigation.ts';

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.style.removeProperty('--sidebar-width');
  resetTestPreferences();
  vi.restoreAllMocks();
});
function fixture() {
  const root = document.createElement('div');
  const rail = document.createElement('aside');
  const handle = document.createElement('button');
  root.append(rail, handle);
  document.body.append(root);
  vi.spyOn(rail, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        width:
          Number.parseFloat(
            document.documentElement.style.getPropertyValue('--sidebar-width'),
          ) || 280,
      }) as DOMRect,
  );
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  handle.releasePointerCapture = vi.fn();
  return {
    root,
    rail,
    handle,
    resize: createSidebarResize(root, rail, handle),
  };
}
it('restores width, supports keyboard limits and reset, and removes handlers on cleanup', () => {
  preferenceStorage.setItem('jab-sidebar-width', '320');
  const { handle, resize } = fixture();
  expect(
    document.documentElement.style.getPropertyValue('--sidebar-width'),
  ).toBe('320px');
  handle.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
  );
  expect(preferenceStorage.getItem('jab-sidebar-width')).toBe('480');
  handle.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
  );
  expect(preferenceStorage.getItem('jab-sidebar-width')).toBe('220');
  handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  expect(preferenceStorage.getItem('jab-sidebar-width')).toBeNull();
  resize.destroy();
  handle.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
  );
  expect(
    document.documentElement.style.getPropertyValue('--sidebar-width'),
  ).toBe('');
});
it('cancels a pointer resize and restores the previous width on unmount', () => {
  const { root, handle, resize } = fixture();
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, {
      clientX: x,
      button: 0,
      bubbles: true,
    });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    handle.dispatchEvent(event);
  };
  pointer('pointerdown', 280);
  pointer('pointermove', 360);
  expect(root.classList.contains('sidebar-resizing')).toBe(true);
  expect(
    document.documentElement.style.getPropertyValue('--sidebar-width'),
  ).toBe('360px');
  pointer('pointercancel', 360);
  expect(
    document.documentElement.style.getPropertyValue('--sidebar-width'),
  ).toBe('');
  expect(root.classList.contains('sidebar-resizing')).toBe(false);
  pointer('pointerdown', 280);
  pointer('pointermove', 350);
  resize.destroy();
  expect(root.classList.contains('sidebar-resizing')).toBe(false);
  expect(
    document.documentElement.style.getPropertyValue('--sidebar-width'),
  ).toBe('');
});

it('focuses Go to project before an earlier brand link when mobile navigation opens', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    addEventListener() {},
    removeEventListener() {},
  }));
  function Harness() {
    const root = useRef<HTMLDivElement>(null);
    const rail = useRef<HTMLElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const resize = useRef<HTMLDivElement>(null);
    const navigation = useNavigation(root, rail, content, resize);
    return createElement(
      'div',
      { ref: root },
      createElement(
        'button',
        { id: 'mobile-menu', onClick: navigation.toggle },
        'Open navigation',
      ),
      createElement(
        'aside',
        { ref: rail },
        createElement('a', { id: 'brand', href: '/' }, 'JAB'),
        createElement('button', { id: 'go-to-project' }, 'Go to project'),
      ),
      createElement('div', { ref: content }),
      createElement('div', { ref: resize }),
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(Harness)));
    await act(() =>
      container.querySelector<HTMLButtonElement>('#mobile-menu')!.click(),
    );
    expect(document.activeElement).toBe(
      container.querySelector('#go-to-project'),
    );
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
  }
});

function ClosingHarness() {
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const resize = useRef<HTMLDivElement>(null);
  const navigation = useNavigation(root, rail, content, resize);
  const [dialogOpen, setDialogOpen] = useState(false);
  useLayoutEffect(() => {
    if (dialogOpen)
      root.current?.querySelector<HTMLElement>('#dialog-control')?.focus();
  }, [dialogOpen]);
  return createElement(
    'div',
    { ref: root },
    createElement(
      'aside',
      { ref: rail },
      createElement('button', { id: 'go-to-project' }, 'Go to project'),
      createElement(
        'button',
        {
          id: 'open-settings',
          onClick: () => {
            navigation.close();
            setDialogOpen(true);
          },
        },
        'Settings',
      ),
    ),
    createElement(
      'button',
      {
        id: 'backdrop',
        onClick: () => {
          navigation.close();
          root.current?.querySelector<HTMLElement>('#mobile-menu')?.focus();
        },
      },
      'Close navigation',
    ),
    createElement(
      'div',
      { ref: content },
      createElement(
        'button',
        { id: 'mobile-menu', onClick: navigation.toggle },
        'Open navigation',
      ),
    ),
    createElement('div', { ref: resize }),
    createElement(
      'dialog',
      { open: dialogOpen },
      createElement('button', { id: 'dialog-control' }, 'Save settings'),
    ),
  );
}
async function mobileClosingFixture() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    addEventListener() {},
    removeEventListener() {},
  }));
  const nativeFocus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options,
  ) {
    for (
      let ancestor: HTMLElement | null = this;
      ancestor;
      ancestor = ancestor.parentElement
    )
      if (ancestor.inert) return;
    nativeFocus.call(this, options);
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(() => root.render(createElement(ClosingHarness)));
  await act(() =>
    container.querySelector<HTMLButtonElement>('#mobile-menu')!.click(),
  );
  expect(document.activeElement).toBe(
    container.querySelector('#go-to-project'),
  );
  return {
    container,
    async cleanup() {
      await act(() => root.unmount());
      vi.unstubAllGlobals();
      delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT;
    },
  };
}
it.each(['Escape', 'backdrop'])(
  'restores menu focus after the content becomes interactive on %s',
  async (mode) => {
    const f = await mobileClosingFixture();
    try {
      await act(() =>
        mode === 'Escape'
          ? f.container.querySelector('#go-to-project')!.dispatchEvent(
              new KeyboardEvent('keydown', {
                bubbles: true,
                cancelable: true,
                key: 'Escape',
              }),
            )
          : f.container.querySelector<HTMLButtonElement>('#backdrop')!.click(),
      );
      expect(document.activeElement).toBe(
        f.container.querySelector('#mobile-menu'),
      );
    } finally {
      await f.cleanup();
    }
  },
);
it('preserves dialog focus when closing navigation opens settings', async () => {
  const f = await mobileClosingFixture();
  try {
    await act(() =>
      f.container.querySelector<HTMLButtonElement>('#open-settings')!.click(),
    );
    expect(document.activeElement).toBe(
      f.container.querySelector('#dialog-control'),
    );
  } finally {
    await f.cleanup();
  }
});

vi.mock('../../../public/preferences.js', async () => ({
  preferenceStorage: (await import('../test/preference-storage.ts'))
    .testPreferenceStorage,
}));
