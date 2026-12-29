import {
  useLayoutEffect,
  useEffectEvent,
  useMemo,
  useRef,
  type CSSProperties,
} from 'react';
import { runningProgress } from '../../../public/board-model.js';
import { observeAurora } from '../lib/aurora.ts';
import { auroraPalette, runtimeColors } from '../lib/runtime-colors.ts';
import type { RuntimeIndicatorPreference } from '../lib/types.ts';
import type { RuntimeMotion } from '../lib/runtime-motion.ts';

function Aurora({
  hues,
  startedAt,
  exiting,
}: {
  hues: number[];
  startedAt: number;
  exiting: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const palette = auroraPalette(hues);
  const getPalette = useEffectEvent(() => palette);
  useLayoutEffect(() => {
    if (canvas.current)
      return observeAurora(canvas.current, startedAt, getPalette, exiting);
  }, [startedAt, exiting]);
  return <canvas ref={canvas} />;
}

export function RuntimeIndicator({
  mode,
  startedAt,
  now,
  motion,
}: {
  mode: RuntimeIndicatorPreference;
  startedAt: number;
  now: number;
  motion?: RuntimeMotion;
}) {
  const delay = useMemo(
    () => motion && Math.min(0, motion.changedAt - performance.now()) + 'ms',
    [motion],
  );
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
            '--aurora-opacity': 0.4 + 0.26 * strength,
            '--sun': `hsl(${hues[0]} 88% 64%)`,
            '--sky': `hsl(${hues[1]} 88% 34%)`,
            '--wave': `hsl(${hues[2]} 88% 45%)`,
            '--deep': `hsl(${hues[3]} 88% 22%)`,
          };
    return (
      <span
        className={`task-runtime task-runtime-${mode}`}
        data-runtime-start={startedAt}
        data-runtime-motion={motion?.phase}
        style={{ ...style, animationDelay: delay }}
        aria-hidden="true"
      >
        {mode === 'aurora' ? (
          <span className="task-runtime-sky">
            <Aurora
              hues={hues}
              startedAt={startedAt}
              exiting={motion?.phase === 'exit'}
            />
          </span>
        ) : (
          <span className="task-runtime-glint" />
        )}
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
