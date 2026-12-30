import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UpdatesPanel, useUpdates } from './updates-panel.tsx';

const { invoke, listen } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));

let root: Root;
let container: HTMLDivElement;
let updates: ReturnType<typeof useUpdates>;
type Status = NonNullable<typeof updates.status>;
let status: Status;
let refresh: () => Promise<void>;
const stop = vi.fn();

function Harness({ open, dirty }: { open: boolean; dirty: boolean }) {
  updates = useUpdates(open);
  return (
    open && (
      <UpdatesPanel
        updates={updates}
        saving={false}
        dirty={dirty || !!updates.changed}
        windows
      />
    )
  );
}
const render = (open = true, dirty = false) =>
  act(() => root.render(<Harness open={open} dirty={dirty} />));
const control = (selector: string) =>
  container.querySelector<HTMLInputElement>(selector)!;
const click = (selector = '.update-actions button') =>
  act(() => control(selector).click());
async function notify(next: Partial<Status>) {
  status = { ...status, ...next };
  await act(refresh);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  status = {
    version: '1.0.0',
    configured: true,
    check: true,
    install: false,
    phase: 'idle',
    updateVersion: null,
    lastChecked: null,
    progress: null,
    error: null,
  };
  listen.mockImplementation(async (_event, handler) => {
    refresh = handler;
    return stop;
  });
  invoke.mockImplementation(async (name) =>
    name === 'update_status' ? status : undefined,
  );
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('syncs tray preferences, keeps drafts across status updates and saves only explicit choices', async () => {
  await render();
  expect(listen).toHaveBeenCalledWith('updates-changed', expect.any(Function));
  await notify({ install: true });
  expect(control('#auto-install').checked).toBe(true);
  await updates.save();
  expect(invoke.mock.calls.map(([name]) => name)).toEqual([
    'update_status',
    'update_status',
  ]);
  await click('#auto-check');
  expect(control('#auto-install').disabled).toBe(true);
  expect(control('#auto-install').checked).toBe(false);
  await notify({ phase: 'checking' });
  expect(updates.changed).toBe(2);
  expect(updates.busy).toBe(false);
  invoke.mockRejectedValueOnce('Could not write preferences.');
  await expect(updates.save()).rejects.toThrow('Could not write preferences.');
  expect(updates.changed).toBe(2);
  await updates.save();
  expect(invoke).toHaveBeenLastCalledWith('save_update_preferences', {
    check: false,
    install: false,
  });
  await notify({
    check: false,
    install: false,
    phase: 'current',
    lastChecked: Date.now(),
  });
  expect(updates.changed).toBe(0);
  await click('#auto-check');
  expect(control('#auto-install').checked).toBe(false);
  await render(false);
  expect(stop).toHaveBeenCalledOnce();
  await render();
  expect(control('#auto-check').checked).toBe(false);
  expect(updates.changed).toBe(0);
});

it('ignores stale replies across events and dialog sessions', async () => {
  let complete!: (status: Status) => void;
  invoke.mockImplementationOnce(
    () =>
      new Promise<Status>((resolve) => {
        complete = resolve;
      }),
  );
  await render();
  await notify({ phase: 'available', updateVersion: '1.1.0' });
  await act(() => complete({ ...status, phase: 'idle' }));
  expect(updates.pending).toBe(true);
  const oldRefresh = refresh;
  await render(false);
  status = { ...status, phase: 'current', updateVersion: null };
  await render();
  invoke.mockClear();
  await act(oldRefresh);
  expect(invoke).not.toHaveBeenCalled();
  expect(container.textContent).toContain('JAB is up to date');
});

it('checks without installing, protects edits and explicitly installs and restarts the offered version', async () => {
  await render();
  await click();
  expect(invoke).toHaveBeenCalledWith('check_for_updates');
  await notify({ phase: 'available', updateVersion: '1.1.0' });
  expect(container.textContent).toContain('closes and restarts JAB');
  expect(control('.release-notes').getAttribute('href')).toBe(
    'https://github.com/mkay1375/jab/releases/tag/v1.1.0',
  );
  await render(true, true);
  expect(control('.update-actions button').disabled).toBe(true);
  await render();
  invoke.mockClear();
  await click();
  expect(invoke).toHaveBeenCalledWith('install_update', { version: '1.1.0' });
  await notify({ phase: 'downloading', progress: 31 });
  expect(control('progress').getAttribute('value')).toBe('31');
  await notify({ phase: 'installing' });
  expect(updates.busy).toBe(true);
  await notify({ phase: 'ready' });
  await click('.defer');
  expect(container.textContent).toContain('Restart pending');
  expect(
    invoke.mock.calls.some(([name]) => name === 'restart_after_update'),
  ).toBe(false);
  await click('#auto-install');
  expect(control('.update-actions button').disabled).toBe(true);
  await click('#auto-install');
  await click();
  expect(invoke).toHaveBeenCalledWith('restart_after_update');
});

it('allows retry after status or update errors and exposes the manual fallback without automatic controls', async () => {
  invoke.mockRejectedValueOnce('Status unavailable');
  await render();
  expect(container.textContent).toContain('Could not load update settings');
  await click('.update-load-error button');
  invoke.mockRejectedValueOnce('Already checking.');
  await click();
  expect(control('[role=alert]').textContent).toBe('Already checking.');
  await notify({ phase: 'current' });
  expect(container.querySelector('[role=alert]')).toBeNull();
  await notify({ phase: 'error', error: 'Check failed.' });
  expect(control('[role=alert]').textContent).toBe('Check failed.');
  await click();
  expect(invoke).toHaveBeenCalledWith('check_for_updates');
  await notify({ phase: 'idle', configured: false, error: null });
  expect(container.querySelector('[role=switch]')).toBeNull();
  expect(control('.update-actions button').textContent).toBe('View releases');
  invoke.mockClear();
  await click();
  expect(invoke).toHaveBeenCalledWith('check_for_updates');
});
