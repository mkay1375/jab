import { useEffect, useState } from 'react';
import { post, request } from '../lib/api.ts';
import type { BriefingSettings } from '../lib/types.ts';

interface Model {
  slug: string;
  name: string;
  efforts: string[];
}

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
  const [models, setModels] = useState<Model[]>([]);
  const [manual, setManual] = useState(false);
  const { instanceId, model = '', reasoning = 'medium' } = value;
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    request<{ models: Model[] }>('/api/briefing/models', post({ instanceId }))
      .then((reply) => {
        if (!cancelled) setModels(reply.models ?? []);
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [instanceId, active]);

  const selected = models.find((m) => m.slug === model);
  const custom = manual || !!(model && !selected);
  const efforts = selected?.efforts.length
    ? selected.efforts
    : Object.keys(labels);
  return (
    <div className="briefing-options">
      <label>
        Model
        <select
          id="briefing-model"
          disabled={saving}
          value={custom ? '@custom' : model}
          onChange={(event) => {
            const id = event.target.value;
            setManual(id === '@custom');
            const levels = models.find((m) => m.slug === id)?.efforts;
            onChange({
              ...value,
              model: id === '@custom' ? '' : id,
              reasoning:
                levels?.length && !levels.includes(reasoning) && reasoning
                  ? ''
                  : reasoning,
            });
          }}
        >
          <option value="">Auto (Codex default)</option>
          {models.map((m) => (
            <option key={m.slug} value={m.slug}>
              {m.name}
            </option>
          ))}
          <option value="@custom">Custom model ID</option>
        </select>
      </label>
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
              style: event.target.value === 'detailed' ? 'detailed' : 'concise',
            })
          }
        >
          <option value="concise">Concise</option>
          <option value="detailed">Detailed</option>
        </select>
      </label>
      {custom && (
        <label className="model-id">
          Custom model ID
          <input
            id="briefing-model-id"
            disabled={saving}
            required
            pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]*"
            maxLength={120}
            value={model}
            onChange={(event) => {
              setManual(true);
              onChange({ ...value, model: event.target.value });
            }}
          />
        </label>
      )}
    </div>
  );
}
