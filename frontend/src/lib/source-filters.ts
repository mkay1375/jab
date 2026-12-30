import { useEffect, useMemo, useState } from 'react';
import { preferenceStorage } from '../../../public/preferences.js';
import { environmentId } from './agents.ts';
import type { BoardSnapshot, Instance } from './types.ts';

function useFilter(key: string) {
  const [value, setValue] = useState(
    () => preferenceStorage.getItem(key) || '',
  );
  return [
    value,
    (next: string) => {
      setValue(next);
      preferenceStorage.setItem(key, next);
    },
  ] as const;
}

export function useSourceFilters(board?: BoardSnapshot) {
  const [instance, setInstance] = useFilter('jab-profile-filter');
  const [environment, setEnvironment] = useFilter('jab-environment-filter');
  const [harness, setHarness] = useFilter('jab-harness-filter');
  const profiles = useMemo(() => {
    const all = new Map<string, Instance>(
      board?.instances.map((p) => [p.id, p]),
    );
    // Work remains filterable after a profile is removed.
    for (const task of board?.tasks || []) {
      // Older boards can retain tasks with no profile in their payload.
      if (typeof task.instanceId !== 'string' || !task.instanceId) continue;
      if (!all.has(task.instanceId))
        all.set(task.instanceId, {
          id: task.instanceId,
          name: 'Removed profile · ' + task.instanceId.slice(0, 8),
          enabled: false,
          custom: true,
          harness: task.harness,
          environmentId: task.environmentId,
        });
    }
    return [...all.values()];
  }, [board?.instances, board?.tasks]);
  useEffect(() => {
    if (!board) return;
    if (instance && !profiles.some((p) => p.id === instance)) setInstance('');
    if (environment && !profiles.some((p) => environmentId(p) === environment))
      setEnvironment('');
    if (harness && !profiles.some((p) => (p.harness ?? 'codex') === harness))
      setHarness('');
  }, [board, profiles, instance, harness, environment]);
  function reset() {
    setEnvironment('');
    setHarness('');
    setInstance('');
  }
  return {
    profiles,
    instance,
    setInstance,
    environment,
    setEnvironment,
    harness,
    setHarness,
    reset,
  };
}
