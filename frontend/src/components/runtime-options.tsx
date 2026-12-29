import type { RuntimeIndicatorPreference } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { RuntimeIndicator } from './runtime-indicator.tsx';

const sampleMinutes = 25;

const options = {
  bar: {
    label: 'Progress bar',
    help: 'The bar fills every 30 minutes. Each new color covers the previous one.',
  },
  edge: {
    label: 'Bottom edge',
    help: 'A soft glow pulses along the bottom and shifts from blue to red over 90 minutes.',
  },
  aurora: {
    label: 'Aurora',
    help: 'Waves of light drift across the card, shifting from blue to red over 90 minutes.',
  },
  off: {
    label: 'Off',
    help: 'Running cards still show the status and elapsed time.',
  },
};

export function RuntimeOptions({
  value,
  onChange,
  disabled,
}: {
  value: RuntimeIndicatorPreference;
  onChange: (mode: RuntimeIndicatorPreference) => void;
  disabled: boolean;
}) {
  return (
    <fieldset
      className="appearance runtime-options"
      aria-describedby="runtime-help"
    >
      <legend>Task runtime indicator</legend>
      <div className="themes">
        {(['bar', 'edge', 'aurora', 'off'] as const).map((mode) => (
          <label key={mode} className="theme">
            <input
              className="hidden-radio"
              name="runtimeIndicator"
              type="radio"
              id={'runtime-' + mode}
              value={mode}
              checked={value === mode}
              onChange={() => onChange(mode)}
              disabled={disabled}
            />
            <span className="preview" aria-hidden="true">
              <span className="runtime-sample">
                <span className="muted">Codex</span>
                <strong>Refine filters</strong>
                <span className="sample-status">
                  <span className="status-dot" /> Codex running
                  <span>· {sampleMinutes}m</span>
                </span>
                <RuntimeIndicator
                  mode={mode}
                  startedAt={0}
                  now={sampleMinutes * 60_000}
                />
              </span>
              <span className="selected-check">
                <Icon name="check" />
              </span>
            </span>
            {options[mode].label}
          </label>
        ))}
      </div>
      <p className="help" id="runtime-help" aria-live="polite">
        {options[value].help}
      </p>
    </fieldset>
  );
}
