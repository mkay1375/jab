import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Instance, Todo } from '../lib/types.ts';
import { TodoLane } from './todo-lane.tsx';

const platform = vi.hoisted(() => ({ desktop: false, os: 'macos' }));
vi.mock('../lib/desktop.ts', () => platform);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async () => ({ desktop: true, os: platform.os }),
}));

const main = { id: 'main', name: 'Codex', enabled: true, custom: false };
const other = {
  ...main,
  id: 'other',
  name: 'Work',
  custom: true,
  profile: 'Work',
};
const todo: Todo = {
  id: 'one',
  title: 'Review navigation',
  note: 'By Friday',
  status: 'draft',
  instanceId: main.id,
  cwd: '/workspace/demo',
};
const prompt = 'Check keyboard navigation.';
let root: Root;
let container: HTMLDivElement;
const applyBoard = vi.fn();

function render(row: Todo = todo, instances: Instance[] = [main, other]) {
  const board = {
    drafts: [row],
    instances,
    tasks: [],
  };
  return act(async () =>
    root.render(
      <TodoLane
        board={board}
        rows={board.drafts}
        columns={{ collapsed: new Set(), toggle: vi.fn() }}
        projects={{ isCollapsed: () => false, toggle: vi.fn() }}
        notify={vi.fn()}
        applyBoard={applyBoard}
        instanceId={row.instanceId}
        cwd={row.cwd}
      />,
    ),
  );
}
const button = (label: string) =>
  [
    ...container.querySelectorAll<HTMLButtonElement>(
      container.querySelector('dialog[open]') ? 'dialog button' : 'button',
    ),
  ].find(
    (el) =>
      (el.getAttribute('aria-label') || el.textContent) === label ||
      el.title === label,
  );
const click = (name: string) => act(async () => button(name)!.click());
const select = (name: string) =>
  container.querySelector<HTMLSelectElement>(
    'select[aria-label="' + name + '"]',
  )!;
function choose(name: string, value: string) {
  return act(async () => {
    const field = select(name);
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function () {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function () {
      this.open = false;
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  platform.desktop = false;
  platform.os = 'macos';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('retries skill discovery and clears selections when the destination changes', async () => {
  const skill = { name: 'review', path: '/workspace/skills/review/SKILL.md' };
  let attempts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/todo/detail')
        return Response.json({ prompt, skills: [skill] });
      if (url === '/api/todo/skills') {
        expect(JSON.parse(String(init.body))).toEqual({
          id: todo.id,
          instanceId: main.id,
          cwd: todo.cwd,
          browsed: false,
        });
        if (!attempts++)
          return Response.json({ error: 'Unavailable' }, { status: 500 });
        return Response.json([
          { ...skill, name: 'renamed', description: 'Review changes' },
        ]);
      }
      return Response.json(
        [todo.cwd, '/workspace/other'].map((path) => ({
          path,
          name: path,
          environmentId: 'local',
        })),
      );
    }),
  );
  await render();
  await click('Edit Todo');
  expect(button('Remove review')).toBeDefined();
  const field = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )!.set!.call(field, prompt + ' $');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Retry');
  await act(async () =>
    container.querySelector<HTMLElement>('[role="option"]')!.click(),
  );
  expect(button('Remove review')).toBeUndefined();
  expect(field.value).toBe(prompt + ' $renamed ');
  await choose('Project', '/workspace/other');
  expect(field.value).toBe(prompt + ' $renamed ');
  expect(container.querySelector('.skill-list')).toBeNull();
});

it('requires a current project from the selected instance and preserves edits after a failed save', async () => {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === '/api/todo/detail') return Response.json({ prompt });
    if (url === '/api/todo')
      return Response.json({ error: 'Disk full' }, { status: 500 });
    const path = url.endsWith('other') ? '/workspace/other' : todo.cwd;
    return Response.json([{ path, name: 'Demo', environmentId: 'local' }]);
  });
  vi.stubGlobal('fetch', fetch);
  await render();
  expect(fetch).not.toHaveBeenCalled();
  await click('Edit Todo');
  expect(select('Project').value).toBe(todo.cwd);
  await choose('Codex instance', other.id);
  expect(select('Project').value).toBe('');
  expect([...select('Project').options].map((option) => option.value)).toEqual([
    '',
    '/workspace/other',
    'browse-folder',
  ]);
  expect(button('Save changes')!.disabled).toBe(true);
  await choose('Project', '/workspace/other');
  await click('Save changes');
  expect(container.querySelector('[role=alert]')!.textContent).toBe(
    'Disk full',
  );
  expect(container.querySelector('textarea')!.value).toBe(prompt);
  expect(select('Project').value).toBe('/workspace/other');
  expect(JSON.parse(String(fetch.mock.calls.at(-1)![1].body))).toEqual({
    action: 'save',
    id: todo.id,
    title: todo.title,
    note: todo.note,
    prompt,
    cwd: '/workspace/other',
    instanceId: other.id,
  });
  await click('Cancel');
  await click('Keep editing');
  expect(container.querySelector('textarea')!.value).toBe(prompt);
  await click('Close');
  await click('Discard changes');
  expect(button('Edit Todo')).toBeDefined();
  expect(applyBoard).not.toHaveBeenCalled();
});

it('submits the saved ID once and shows a recoverable launch failure', async () => {
  const failed = { ...todo, error: 'Could not open Codex.' };
  const fetch = vi.fn(async () => Response.json({ drafts: [failed] }));
  vi.stubGlobal('fetch', fetch);
  await render();
  const start = button('Start in Codex')!;
  await act(async () => {
    start.click();
    start.click();
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    '/api/todo',
    expect.objectContaining({
      body: JSON.stringify({ action: 'send', id: todo.id }),
    }),
  );
  expect(applyBoard).toHaveBeenCalledWith({ drafts: [failed] });
  await render(failed);
  expect(container.querySelector('[role=alert]')!.textContent).toBe(
    failed.error,
  );
  expect(button('Edit Todo')!.disabled).toBe(false);
});

it('keeps Starting steady while a newly queued chat joins the board', async () => {
  vi.useFakeTimers();
  const queued = {
    ...todo,
    status: 'queued' as const,
    openUrl: 'codex://threads/test',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ drafts: [queued] })),
  );
  await render();
  await click('Start in Codex');
  await render(queued);
  expect(button('Starting…')!.disabled).toBe(true);
  expect(button('Open in Codex')).toBeUndefined();
  expect(container.textContent).not.toContain('Queued');
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  await render({ ...queued });
  act(() => {
    vi.advanceTimersByTime(499);
  });
  expect(button('Retry wake')).toBeUndefined();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(button('Retry wake')!.disabled).toBe(false);
  expect(button('Open in Codex')).toBeDefined();
  expect(container.textContent).toContain('Queued');
});

it('shows a wake failure immediately during the queue delay', async () => {
  const queued = {
    ...todo,
    status: 'queued' as const,
    openUrl: 'codex://threads/test',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ drafts: [queued] })),
  );
  await render();
  await click('Start in Codex');
  await render(queued);
  expect(button('Starting…')).toBeDefined();
  await render({ ...queued, error: 'Wake failed.' });
  expect(container.querySelector('[role=alert]')!.textContent).toBe(
    'Wake failed.',
  );
  expect(button('Retry wake')!.disabled).toBe(false);
});

it('can queue the prompt in a created but unsent chat', async () => {
  const fetch = vi.fn(async () => Response.json({ drafts: [] }));
  vi.stubGlobal('fetch', fetch);
  await render({ ...todo, status: 'created' });
  expect(button('Retry wake')).toBeUndefined();
  expect(button('Edit Todo')).toBeUndefined();
  await click('Queue prompt');
  expect(fetch).toHaveBeenCalledWith(
    '/api/todo',
    expect.objectContaining({
      body: JSON.stringify({ action: 'queue', id: todo.id }),
    }),
  );
});

it.each(['queued', 'uncertain'] as const)(
  'allows only viewing, opening, waking or removing a %s Todo',
  async (status) => {
    const fetch = vi.fn(async (url: string, _init: RequestInit) =>
      Response.json(url === '/api/todo/detail' ? { prompt } : {}),
    );
    vi.stubGlobal('fetch', fetch);
    const openUrl = 'codex://threads/test';
    await render({ ...todo, status, openUrl });
    expect(button('Start in Codex')).toBeUndefined();
    expect(button('Edit Todo')).toBeUndefined();
    await click('View Todo');
    expect(container.querySelector('textarea')!.readOnly).toBe(true);
    expect(container.querySelector('textarea')!.value).toBe(prompt);
    expect(button('Save changes')).toBeUndefined();
    await click('Done');
    await click('Open in Codex');
    await click('Retry wake');
    await click('Delete Todo');
    expect(container.textContent).toContain('won’t cancel');
    await click('Delete Todo');
    expect(
      fetch.mock.calls.map(([url, init]) => [
        url,
        JSON.parse(String(init.body)),
      ]),
    ).toEqual([
      ['/api/todo/detail', { id: todo.id }],
      ['/api/todo', { action: 'open', id: todo.id }],
      ['/api/todo', { action: 'wake', id: todo.id }],
      ['/api/todo', { action: 'delete', id: todo.id }],
    ]);
  },
);

it('blocks duplicate sends and removal during handoff', async () => {
  await render({ ...todo, status: 'sending' });
  expect(button('Start in Codex')).toBeUndefined();
  expect(button('Starting…')!.disabled).toBe(true);
  expect(button('Delete Todo')!.disabled).toBe(true);
});

it.each([
  { ...main, enabled: false },
  { ...main, distro: 'demo' },
  { ...main, custom: true },
])('blocks launch for an unsupported instance %#', async (instance) => {
  await render(todo, [instance]);
  expect(button('Start in Codex')!.disabled).toBe(true);
  expect(button('Edit Todo')!.disabled).toBe(false);
});

it('allows Windows Desktop to start Todos only on the default home', async () => {
  platform.desktop = true;
  platform.os = 'windows';
  await render(todo, [{ ...main, todoEligible: true }]);
  expect(button('Start in Codex')!.disabled).toBe(false);
  await render(todo, [{ ...main, todoEligible: false }]);
  expect(button('Start in Codex')!.disabled).toBe(true);
  expect(container.textContent).toContain('default Codex home');
});

it('blocks launch on Linux desktop hosts', async () => {
  platform.desktop = true;
  platform.os = 'linux';
  await render();
  expect(button('Start in Codex')!.disabled).toBe(true);
  expect(container.textContent).toContain('macOS');
});

it('keeps the saved copy reviewable after activity without a receipt', async () => {
  await render({ ...todo, status: 'review', openUrl: 'codex://threads/demo' });
  expect(button('View Todo')).toBeDefined();
  expect(button('Open in Codex')).toBeDefined();
  expect(button('Start in Codex')).toBeUndefined();
  expect(button('Queue prompt')).toBeUndefined();
  expect(button('Retry wake')).toBeUndefined();
  expect(container.textContent).toContain('delivery wasn’t confirmed');
});

it('keeps the preview separate from the optional title', async () => {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === '/api/todo/detail') return Response.json({ prompt });
    if (url === '/api/todo') return Response.json({ drafts: [] });
    return Response.json([
      { path: todo.cwd, name: 'Demo', environmentId: 'local' },
    ]);
  });
  vi.stubGlobal('fetch', fetch);
  await render({ ...todo, title: '', preview: prompt });
  expect(container.querySelector('.task-title-open')?.textContent).toBe(prompt);
  await click(prompt);
  expect(container.querySelector('input')?.value).toBe('');
  await click('Save changes');
  expect(JSON.parse(String(fetch.mock.calls.at(-1)![1].body))).toMatchObject({
    title: '',
    prompt,
  });
});

it('keeps a clean draft unchanged when browsing is canceled', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/todo/detail') return Response.json({ prompt });
    if (url.startsWith('/api/browse-folder')) return Response.json(null);
    return Response.json([
      { path: todo.cwd, name: 'Demo', environmentId: 'local' },
    ]);
  });
  await render();
  await click('Edit Todo');
  await choose('Project', 'browse-folder');
  expect(select('Project').value).toBe(todo.cwd);
  await click('Cancel');
  expect(button('New Todo')).toBeDefined();
});

it('does not offer the local folder picker for WSL', async () => {
  vi.stubGlobal('fetch', async () => Response.json([]));
  await render(todo, [{ ...main, distro: 'demo' }]);
  await click('New Todo');
  expect(select('Project').disabled).toBe(true);
  expect(select('Project').options).toHaveLength(1);
});
