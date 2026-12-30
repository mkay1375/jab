import { preferenceStorage } from './preferences.js';
const storageKey = 'jab-card-click';
const normalize = value => value === 'details' ? 'details' : 'codex';

export function createCardClickPreference(getStorage = () => preferenceStorage) {
  let value = 'codex';
  try { value = normalize(getStorage().getItem(storageKey)); } catch {}
  return {
    get value() { return value; },
    save(next) {
      next = normalize(next);
      getStorage().setItem(storageKey, next);
      value = next;
    },
  };
}

export function taskClickActions(entry, preference) {
  const linked = entry.kind === 'chat' && (entry.task.harness ?? 'codex') === 'codex' && Boolean(entry.task.openUrl);
  const primary = linked ? normalize(preference) : 'details';
  return { primary, alternate: linked ? primary === 'codex' ? 'details' : 'codex' : null };
}

export function preserveTaskFocus(active) {
  const identity = element => ({
    key: element?.dataset.taskFocusKey || element?.dataset.detail,
    role: element?.dataset.taskFocusRole || 'details',
    action: element?.dataset.taskFocusAction || 'details',
  });
  const previous = identity(active);
  return (root = document) => {
    if (!previous.key) return;
    if (active.isConnected && active.getClientRects().length) {
      if (root.activeElement !== active) active.focus({ preventScroll: true });
      return;
    }
    const replacement = [...root.querySelectorAll('[data-task-focus-key], [data-detail]')].find(element => {
      const current = identity(element);
      return current.key === previous.key && current.role === previous.role && current.action === previous.action && element.getClientRects().length;
    });
    replacement?.focus({ preventScroll: true });
  };
}
