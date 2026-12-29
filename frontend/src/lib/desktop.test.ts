import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  bindDesktopKeyboard,
  bindDesktopLinks,
  desktopRequest,
} from './desktop.ts';

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

it('rejects retired dispatch routes before invoking a native command', () => {
  for (const route of [
    'todos',
    'todos/example',
    'todos/example/send',
    'todos/example/remove',
    'todos/example/note',
    'models',
    'skills',
  ]) {
    expect(() => desktopRequest('/api/' + route)).toThrow(
      'Unsupported desktop operation',
    );
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('keeps profile-specific Codex links available', () => {
  const body = {
    url: 'jab://personal/threads/00000000-0000-0000-0000-000000000001',
  };
  desktopRequest('/api/open-codex', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(invoke).toHaveBeenCalledWith('open_codex', {
    input: { body, id: null, instanceId: null, before: null },
  });
});

it('sends Todo actions by local ID and fetches prompts separately', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  for (const action of ['send', 'queue', 'wake', 'open', 'delete']) {
    const body = { action, id };
    desktopRequest('/api/todo', { method: 'POST', body: JSON.stringify(body) });
    expect(invoke).toHaveBeenLastCalledWith('todo', {
      input: { body, id: null, instanceId: null, before: null },
    });
  }
  desktopRequest('/api/todo/detail', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
  expect(invoke).toHaveBeenLastCalledWith('todo_detail', {
    input: expect.objectContaining({ body: { id } }),
  });
});

it('passes task and tag identities in the native mutation body', () => {
  const body = {
    action: 'assign',
    taskId: 'demo-one',
    id: 'urgent',
    assigned: true,
  };
  desktopRequest('/api/tag', { method: 'POST', body: JSON.stringify(body) });
  expect(invoke).toHaveBeenCalledWith('tag', {
    input: { body, id: null, instanceId: null, before: null },
  });
});

it('routes MCP permissions to the native settings command', () => {
  const body = { enabled: false };
  desktopRequest('/api/mcp/settings', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(invoke).toHaveBeenCalledWith('mcp_settings', {
    input: { body, id: 'settings', instanceId: null, before: null },
  });
});

it('keeps tauri:// navigation on the app host and supported paths', () => {
  const assign = vi.fn();
  const doc = document.implementation.createHTMLDocument();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('location', { protocol: 'tauri:', host: 'localhost', assign });
  try {
    bindDesktopLinks();
    const link = doc.body.appendChild(doc.createElement('a'));
    for (const href of [
      'tauri://localhost/chats/demo-running',
      'tauri://other/chats/demo-running',
      'tauri://localhost/unsupported',
      'tauri://localhost/',
    ]) {
      link.href = href;
      link.click();
    }
    expect(assign.mock.calls).toEqual([
      ['tauri://localhost/chats/demo-running'],
      ['tauri://localhost/'],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('consumes only the Escape keypress after desktop shortcuts run', () => {
  const controller = new AbortController();
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  bindDesktopKeyboard(controller.signal);
  const send = (type: string, key: string) =>
    window.dispatchEvent(new KeyboardEvent(type, { key, cancelable: true }));
  try {
    expect(send('keydown', 'Escape')).toBe(true);
    expect(send('keypress', 'Escape')).toBe(false);
    expect(send('keypress', 'Enter')).toBe(true);
  } finally {
    controller.abort();
  }
});
