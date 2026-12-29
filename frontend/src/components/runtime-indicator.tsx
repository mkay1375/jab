import { useEffect, useEffectEvent, useRef, type CSSProperties } from 'react';
import { runningProgress } from '../../../public/board-model.js';
import { observeAurora } from '../lib/aurora.ts';
import { auroraPalette, runtimeColors } from '../lib/runtime-colors.ts';
import type { RuntimeIndicatorPreference } from '../lib/types.ts';

function Aurora({ hues, startedAt }: { hues: number[]; startedAt: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = auroraPalette(hues);
  const getPalette = useEffectEvent(() => palette);
  useEffect(() => {
    if (canvas.current)
      return observeAurora(canvas.current, startedAt, getPalette);
  }, [startedAt]);
  return <canvas ref={canvas} />;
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
  if (mode === 'edge' || mode === 'aurora') {
    const { fraction, edge, hues } = runtimeColors(now - startedAt);
    const strength = Math.sqrt(fraction);
    const style =
      mode === 'edge'
        ? {
            color: edge,
            height: `${13.2 + 2.4 * fraction}%`,
            '--edge-heat': strength * 0.2,
            '--breath-peak': (0.52 + 0.38 * strength) * 0.4,
          }
        : {
            opacity: 0.4 + 0.26 * strength,
            '--sun': `hsl(${hues[0]} 88% 64%)`,
            '--sky': `hsl(${hues[1]} 88% 34%)`,
            '--wave': `hsl(${hues[2]} 88% 45%)`,
            '--deep': `hsl(${hues[3]} 88% 22%)`,
          };
    return (
      <span
        className={`task-runtime task-runtime-${mode}`}
        data-runtime-start={startedAt}
        style={style as CSSProperties}
        aria-hidden="true"
      >
        {mode === 'aurora' && <Aurora hues={hues} startedAt={startedAt} />}
      </span>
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
