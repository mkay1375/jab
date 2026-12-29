import { afterEach, expect, it, vi } from 'vitest';
import { preferenceStorage } from '../../../public/preferences.js';
import { resetTestPreferences } from '../test/preference-storage.ts';
import { readPreferences, savePreferences } from './preferences.ts';

vi.mock('../../../public/preferences.js', async () => ({
  preferenceStorage: (await import('../test/preference-storage.ts'))
    .testPreferenceStorage,
}));
afterEach(() => {
  vi.restoreAllMocks();
  resetTestPreferences();
  localStorage.clear();
});

it('defaults to Codex and System when saved board preferences are absent or unavailable', () => {
  expect(readPreferences()).toEqual({
    cardClick: 'codex',
    theme: 'system',
    hoverActions: true,
    soundEnabled: true,
    runtimeIndicator: 'bar',
  });
  vi.spyOn(preferenceStorage, 'getItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  expect(readPreferences()).toEqual({
    cardClick: 'codex',
    theme: 'system',
    hoverActions: true,
    soundEnabled: true,
    runtimeIndicator: 'bar',
  });
});
it('keeps Aurora and Off and falls back to the progress bar for unknown runtime styles', () => {
  preferenceStorage.setItem('jab-runtime-indicator', 'aurora');
  expect(readPreferences().runtimeIndicator).toBe('aurora');
  preferenceStorage.setItem('jab-runtime-indicator', 'off');
  expect(readPreferences().runtimeIndicator).toBe('off');
  preferenceStorage.setItem('jab-runtime-indicator', 'unknown');
  expect(readPreferences().runtimeIndicator).toBe('bar');
});
it('reads canonical board preferences rather than stale browser import values', () => {
  localStorage.setItem('jab-theme', 'light');
  localStorage.setItem('jab-card-click', 'codex');
  preferenceStorage.setItem('jab-theme', 'dark');
  preferenceStorage.setItem('jab-card-click', 'details');
  preferenceStorage.setItem('jab-hover-actions', 'false');
  preferenceStorage.setItem('jab-sound', 'false');
  preferenceStorage.setItem('jab-runtime-indicator', 'edge');
  expect(readPreferences()).toEqual({
    cardClick: 'details',
    theme: 'dark',
    hoverActions: false,
    soundEnabled: false,
    runtimeIndicator: 'edge',
  });
});
it('waits for durable acknowledgement and never writes browser storage', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(preferenceStorage, 'whenSaved').mockReturnValue(pending);
  const browserWrite = vi.spyOn(Storage.prototype, 'setItem');
  const saving = savePreferences(
    {
      cardClick: 'codex',
      theme: 'system',
      hoverActions: true,
      soundEnabled: true,
      runtimeIndicator: 'bar',
    },
    {
      cardClick: 'details',
      theme: 'dark',
      hoverActions: false,
      soundEnabled: false,
      runtimeIndicator: 'edge',
    },
  );
  let saved = false;
  void saving.then(() => {
    saved = true;
  });
  await Promise.resolve();
  expect(saved).toBe(false);
  expect(browserWrite).not.toHaveBeenCalled();
  release();
  await saving;
  expect(readPreferences()).toEqual({
    cardClick: 'details',
    theme: 'dark',
    hoverActions: false,
    soundEnabled: false,
    runtimeIndicator: 'edge',
  });
});
it('requeues unchanged selections after failure and awaits their retry', async () => {
  const next = {
    cardClick: 'details',
    theme: 'dark',
    hoverActions: false,
    soundEnabled: false,
    runtimeIndicator: 'edge',
  } as const;
  const whenSaved = vi
    .spyOn(preferenceStorage, 'whenSaved')
    .mockRejectedValueOnce(new Error('Lost response'));
  await expect(savePreferences(next, next)).rejects.toThrow(
    'Could not save board preferences. Check the board connection and try Save again.',
  );
  const write = vi.spyOn(preferenceStorage, 'setItem');
  whenSaved.mockResolvedValue(undefined);
  await savePreferences(next, next);
  expect(write.mock.calls).toEqual([
    ['jab-card-click', 'details'],
    ['jab-theme', 'dark'],
    ['jab-hover-actions', 'false'],
    ['jab-sound', 'false'],
    ['jab-runtime-indicator', 'edge'],
  ]);
  expect(whenSaved).toHaveBeenCalledTimes(2);
});
