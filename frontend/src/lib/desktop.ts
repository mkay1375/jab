import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export const desktop = isTauri();
const commands: Record<string, string> = {
  board: 'board',
  todo: 'todo',
  'todo/skills': 'todo_skills',
  'todo/detail': 'todo_detail',
  columns: 'columns',
  tag: 'tag',
  preferences: 'preferences',
  'column-layout': 'column_layout',
  settings: 'settings',
  'mcp/settings': 'mcp_settings',
  'briefing/settings': 'briefing_settings',
  'briefing/history': 'briefing_history',
  'briefing/models': 'briefing_models',
  'briefing/groups': 'briefing_groups',
  'briefing/generate': 'briefing_generate',
  instances: 'instances',
  'agents/detect': 'agents_detect',
  'agents/folder': 'agents_folder',
  'agents/preview': 'agents_preview',
  'agents/check': 'agents_check',
  'agents/reconnect': 'agents_reconnect',
  'open-codex': 'open_codex',
  projects: 'projects',
  'browse-folder': 'browse_folder',
  'project-terminal': 'project_terminal',
  'history/more': 'history_more',
  refresh: 'refresh',
};
const actions: Record<string, string> = {
  'open-terminal': 'open_terminal',
  note: 'note',
  rename: 'rename',
  'auto-resolve': 'auto_resolve',
  'cancel-auto-resolve': 'cancel_auto_resolve',
  later: 'later',
  done: 'done',
  pull: 'pull',
};
export function desktopRequest<T>(path: string, init?: RequestInit) {
  const url = new URL(path, location.href);
  const route = url.pathname.slice(5);
  const [group, id, action] = route.split('/');
  const command =
    route === 'preferences' && init?.method === 'POST'
      ? 'save_preferences'
      : (commands[route] ??
        (group === 'tasks' && action
          ? actions[action]
          : group === 'chats'
            ? 'conversation'
            : undefined));
  if (!command) throw new Error('Unsupported desktop operation');
  return invoke<T>(command, {
    input: {
      id: id ? decodeURIComponent(id) : null,
      instanceId: url.searchParams.get('instanceId'),
      before: url.searchParams.get('before'),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    },
  });
}

export function subscribeBoard(reload: () => void) {
  return listen<number>('board-changed', reload);
}

export function bindDesktopKeyboard(signal?: AbortSignal) {
  if (!navigator.platform.startsWith('Mac')) return;
  // WKWebView forwards unhandled Escape presses to AppKit. Cancel keypress
  // only, so keydown shortcuts and native dialog cancellation still run.
  window.addEventListener(
    'keypress',
    (event) => {
      if (event.key === 'Escape') event.preventDefault();
    },
    { signal },
  );
}

export function bindDesktopLinks() {
  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element && event.target.closest('a');
    if (!link || event.defaultPrevented || !link.href) return;
    event.preventDefault();
    const url = new URL(link.href);
    // Custom Tauri URLs can have an opaque origin. Compare the scheme and host
    // (including the port) for both tauri://localhost and Windows HTTP(S).
    if (url.protocol === location.protocol && url.host === location.host) {
      if (url.pathname === '/open-codex') {
        void desktopRequest('/api/open-codex', {
          body: JSON.stringify({
            url: new URLSearchParams(url.hash.slice(1)).get('chat'),
          }),
        }).catch((error) => window.alert(error.message));
      } else if (/^\/chats\/[\w-]+$/.test(url.pathname) || url.pathname === '/')
        location.assign(url.href);
    } else if (['https:', 'http:'].includes(url.protocol)) {
      void invoke('external_link', { url: url.href }).catch((error) =>
        window.alert(String(error)),
      );
    }
  });
}
