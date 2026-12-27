import type { CSSProperties } from 'react';
import { runningProgress } from '../../../public/board-model.js';
import type { RuntimeIndicatorPreference } from '../lib/types.ts';

const stops = [
  [10, 'blue'],
  [30, 'aqua'],
  [45, 'gold'],
  [60, 'orange'],
  [90, 'red'],
] as const;

function edgeStyle(minutes: number): CSSProperties {
  const fraction = minutes / 90;
  let color = 'var(--edge-blue)';
  for (let i = 1; i < stops.length; i++) {
    const [start, from] = stops[i - 1];
    const [end, to] = stops[i];
    if (minutes > end) continue;
    if (minutes <= start) break;
    const weight = ((minutes - start) / (end - start)) * 100;
    color = `color-mix(in srgb, var(--edge-${from}), var(--edge-${to}) ${weight}%)`;
    break;
  }
  return {
    color,
    height: `${13.2 + 2.4 * fraction}%`,
    opacity: Math.sqrt(fraction) * 0.2,
  };
}

export function RuntimeIndicator({
  mode,
  startedAt,
  now,
}: {
  mode: RuntimeIndicatorPreference;
  startedAt: number;
  now: number;
}) {
  if (mode === 'off') return null;
  if (mode === 'edge') {
    const minutes = Math.min(90, Math.max(0, (now - startedAt) / 60_000));
    return (
      <span
        className="task-runtime task-runtime-edge"
        data-runtime-start={startedAt}
        style={edgeStyle(minutes)}
        aria-hidden="true"
      />
    );
  }
  const { phase, percent } = runningProgress(startedAt, now);
  return (
    <span
      className="task-runtime task-runtime-bar"
      data-runtime-start={startedAt}
      data-runtime-phase={phase}
      style={{ '--runtime-progress': percent + '%' } as CSSProperties}
      aria-hidden="true"
    >
      <span className="task-runtime-fill" />
    </span>
  );
}
