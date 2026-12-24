import { ModelPicker } from './model-picker.tsx';
import type { BriefingSettings } from '../lib/types.ts';

const labels: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
};

export function BriefingModel({
  value,
  onChange,
  saving,
  active,
}: {
  value: BriefingSettings;
  onChange: (value: BriefingSettings) => void;
  saving: boolean;
  active: boolean;
}) {
  const { instanceId, model, reasoning = 'medium' } = value;
  return (
    <div className="briefing-options">
      <ModelPicker
        id="briefing-model"
        instanceId={active ? instanceId : undefined}
        model={model}
        disabled={saving}
        onChange={(model, levels) =>
          onChange({
            ...value,
            model,
            reasoning:
              levels?.length && !levels.includes(reasoning) && reasoning
                ? ''
                : reasoning,
          })
        }
      >
        {(levels) => {
          const efforts = levels?.length ? levels : Object.keys(labels);
          return (
            <>
              <label>
                Reasoning effort
                <select
                  id="briefing-reasoning"
                  disabled={saving}
                  value={reasoning}
                  onChange={(event) =>
                    onChange({ ...value, reasoning: event.target.value })
                  }
                >
                  <option value="">Auto</option>
                  {[...new Set([...efforts, reasoning])]
                    .filter(Boolean)
                    .map((level) => (
                      <option key={level} value={level}>
                        {labels[level]}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Detail level
                <select
                  id="briefing-style"
                  disabled={saving}
                  value={value.style ?? 'concise'}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      style:
                        event.target.value === 'detailed'
                          ? 'detailed'
                          : 'concise',
                    })
                  }
                >
                  <option value="concise">Concise</option>
                  <option value="detailed">Detailed</option>
                </select>
              </label>
            </>
          );
        }}
      </ModelPicker>
    </div>
  );
}
