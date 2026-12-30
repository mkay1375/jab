export const preferenceKeys = [
  'jab-environment-filter', 'jab-harness-filter', 'jab-profile-filter',
  'jab-theme', 'jab-sound', 'jab-card-click', 'jab-hover-actions', 'jab-runtime-indicator', 'jab-sort', 'jab-sidebar',
  'jab-sidebar-width', 'jab-status-filter', 'jab-collapsed-projects', 'jab-pinned-projects',
  'jab-closed-projects', 'jab-hide-projects', 'jab-collapsed-columns', 'jab-task-preferences', 'jab-todo-defaults',
];

let preferenceErrorHandler;
let nativeRequest;
export function useNativePreferences(request) { nativeRequest = request; }
export function setPreferenceErrorHandler(handler) {
  preferenceErrorHandler = handler;
}
function clearError() {
  preferenceErrorHandler?.(null, '');
}

function reportError(error) {
  const message = `Could not persist board preferences: ${error.message}. Your changes may be lost when this page closes. Reload the page or change a preference to retry.`;
  if (preferenceErrorHandler) preferenceErrorHandler(error, message);
  else {
    const target = globalThis.document?.getElementById('action-error') ||
      globalThis.document?.getElementById('chat-state') || globalThis.document?.getElementById('launch-status');
    if (target) { target.textContent = message; target.hidden = false; }
  }
  globalThis.console?.error(message);
}

// UI controls can read synchronously after bootstrap. Only SQLite is durable;
// localStorage is read once as an import source and is never written again.
export function createPreferenceStorage({ fetch = globalThis.fetch, onError = reportError } = {}) {
  let values = new Map();
  let saved = new Map();
  const uncertain = new Set();
  let loaded = false;
  let pending = Promise.resolve();
  let failure;
  let loading;
  async function request(body) {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    if (nativeRequest) return nativeRequest(body);
    const response = await fetch('/api/preferences', body === undefined ? undefined : {
      method: 'POST', keepalive: new TextEncoder().encode(serialized).length < 60000,
      headers: { 'Content-Type': 'application/json' }, body: serialized,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The preference request failed');
    return result;
  }
  function write() {
    pending = pending.then(async () => {
      const changes = Object.create(null);
      for (const key of preferenceKeys) {
        if (uncertain.has(key) || values.get(key) !== saved.get(key)) changes[key] = values.get(key) ?? null;
      }
      if (!Object.keys(changes).length) { failure = undefined; if (onError === reportError) clearError(); return; }
      try {
        await request({ changes });
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) saved.delete(key); else saved.set(key, value);
          uncertain.delete(key);
        }
        failure = undefined;
        if (onError === reportError) clearError();
      } catch (error) {
        // A lost response may follow a committed write. Reassert these keys
        // even if the user next selects the last acknowledged value.
        for (const key of Object.keys(changes)) uncertain.add(key);
        failure = error;
        onError(error);
      }
    });
  }
  return {
    initialize(legacyStorage = () => globalThis.localStorage) {
      return loading ||= (async () => {
        try {
          const legacy = Object.create(null);
          try {
            const source = legacyStorage();
            for (const key of preferenceKeys) {
              const value = source?.getItem(key);
              if (value != null) legacy[key] = value;
            }
          } catch { /* Browser storage may be disabled. SQLite still works. */ }
          // The server imports missing keys and records completion atomically.
          const result = await request({ legacy });
          values = new Map(Object.entries(result));
          saved = new Map(values);
          loaded = true;
          if (onError === reportError) clearError();
          return true;
        } catch (error) {
          failure = error;
          onError(error);
          return false;
        }
      })();
    },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) {
      if (!preferenceKeys.includes(key)) throw new Error('Unknown preference');
      if (!loaded) throw new Error('Preferences have not loaded. Reload the page to retry.');
      values.set(key, String(value));
      write();
    },
    removeItem(key) {
      if (!preferenceKeys.includes(key)) throw new Error('Unknown preference');
      if (!loaded) throw new Error('Preferences have not loaded. Reload the page to retry.');
      values.delete(key);
      write();
    },
    async whenSaved() { await pending; if (failure) throw failure; },
  };
}

export const preferenceStorage = createPreferenceStorage();
export const initializePreferences = () => preferenceStorage.initialize();
