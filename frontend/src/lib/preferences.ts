import { useCallback, useLayoutEffect, useState } from 'react';
import type {
  CardClickPreference,
  RuntimeIndicatorPreference,
  ThemePreference,
} from './types.ts';
import { preferenceStorage } from '../../../public/preferences.js';

export interface BrowserPreferences {
  cardClick: CardClickPreference;
  theme: ThemePreference;
  hoverActions: boolean;
  soundEnabled: boolean;
  runtimeIndicator: RuntimeIndicatorPreference;
}

export function readPreferences(): BrowserPreferences {
  let cardClick: CardClickPreference = 'codex';
  let theme: ThemePreference = 'system';
  try {
    if (preferenceStorage.getItem('jab-card-click') === 'details')
      cardClick = 'details';
  } catch {}
  try {
    const saved = preferenceStorage.getItem('jab-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {}
  let hoverActions = true;
  try {
    hoverActions = preferenceStorage.getItem('jab-hover-actions') !== 'false';
  } catch {}
  let soundEnabled = true;
  try {
    soundEnabled = preferenceStorage.getItem('jab-sound') !== 'false';
  } catch {}
  let runtimeIndicator: RuntimeIndicatorPreference = 'bar';
  try {
    const saved = preferenceStorage.getItem('jab-runtime-indicator');
    if (saved === 'edge' || saved === 'aurora' || saved === 'off')
      runtimeIndicator = saved;
  } catch {}
  return { cardClick, theme, hoverActions, soundEnabled, runtimeIndicator };
}

export async function savePreferences(
  _previous: BrowserPreferences,
  next: BrowserPreferences,
): Promise<void> {
  try {
    // Reassert all values so Save can retry a write with an uncertain result.
    preferenceStorage.setItem('jab-card-click', next.cardClick);
    preferenceStorage.setItem('jab-theme', next.theme);
    preferenceStorage.setItem('jab-hover-actions', String(next.hoverActions));
    preferenceStorage.setItem('jab-sound', String(next.soundEnabled));
    preferenceStorage.setItem('jab-runtime-indicator', next.runtimeIndicator);
    await preferenceStorage.whenSaved();
  } catch {
    throw new Error(
      'Could not save board preferences. Check the board connection and try Save again.',
    );
  }
}

export function usePreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);
  // Lifted cards move outside the app root during a drag.
  useLayoutEffect(() => {
    document.body.dataset.hoverActions = String(preferences.hoverActions);
    return () => {
      delete document.body.dataset.hoverActions;
    };
  }, [preferences.hoverActions]);
  const onSaved = useCallback((next: BrowserPreferences) => {
    document.documentElement.dataset.theme = next.theme;
    setPreferences(next);
  }, []);
  return { ...preferences, onSaved };
}
