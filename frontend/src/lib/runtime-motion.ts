import { useLayoutEffect, useRef, useState } from 'react';
import { runningStartedAt } from '../../../public/board-model.js';
import type { RuntimeIndicatorPreference, TaskEntry } from './types.ts';

export interface RuntimeMotion {
  phase: 'enter' | 'exit';
  startedAt: number;
  changedAt: number;
}

const reducedQuery = '(prefers-reduced-motion: reduce)';

// Keep the layer through the longest animation for each phase, including
// the glint on entry. Hidden cards may never dispatch animationend.
const endsAt = ({ phase, changedAt }: RuntimeMotion) =>
  changedAt + (phase === 'exit' ? 480 : 820);

// Open cards remount when they move between status groups. Compare the
// displayed snapshots above those groups, including the last timed turn.
export function useRuntimeMotion(
  entries: readonly TaskEntry[],
  mode: RuntimeIndicatorPreference,
) {
  const previous = useRef(new Map<string, number | null>());
  const [motions, setMotions] = useState(new Map<string, RuntimeMotion>());
  useLayoutEffect(() => {
    previous.current.clear();
    const reset = () => {
      setMotions((active) => (active.size ? new Map() : active));
    };
    reset();
    if (mode !== 'edge' && mode !== 'aurora') return;
    const reduced = matchMedia(reducedQuery);
    reduced.addEventListener('change', reset);
    return () => reduced.removeEventListener('change', reset);
  }, [mode]);

  useLayoutEffect(() => {
    if (mode !== 'edge' && mode !== 'aurora') return;
    const current = new Map<string, number | null>();
    const next = new Map<string, RuntimeMotion>();
    const changedAt = performance.now();
    const animate = !document.hidden && !matchMedia(reducedQuery).matches;
    for (const { task } of entries) {
      const start = runningStartedAt(task) as number | null;
      const before = previous.current.get(task.id);
      current.set(task.id, start);
      if (!animate || before === undefined) continue;
      if (before === start) {
        const active = motions.get(task.id);
        if (active) next.set(task.id, active);
      } else if (start) {
        next.set(task.id, { phase: 'enter', startedAt: start, changedAt });
      } else if (before) {
        next.set(task.id, { phase: 'exit', startedAt: before, changedAt });
      }
    }
    previous.current = current;
    if (
      next.size !== motions.size ||
      [...next].some(([id, motion]) => motion !== motions.get(id))
    )
      setMotions(next);
  }, [entries, mode, motions]);

  useLayoutEffect(() => {
    if (!motions.size) return;
    const deadline = Math.min(...[...motions.values()].map(endsAt));
    const timer = setTimeout(() => {
      const now = Math.max(performance.now(), deadline);
      setMotions(new Map([...motions].filter(([, m]) => endsAt(m) > now)));
    }, deadline - performance.now());
    return () => clearTimeout(timer);
  }, [motions]);
  return motions;
}
