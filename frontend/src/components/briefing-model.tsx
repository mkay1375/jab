import { ModelPicker, ReasoningPicker } from './model-picker.tsx';
import type { BriefingSettings } from '../lib/types.ts';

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
          return (
            <>
              <ReasoningPicker
                id="briefing-reasoning"
                disabled={saving}
                reasoning={reasoning}
                levels={levels}
                onChange={(reasoning) => onChange({ ...value, reasoning })}
              />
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
