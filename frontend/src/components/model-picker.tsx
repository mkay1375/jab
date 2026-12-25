import { useEffect, useState } from 'react';
import { post, request } from '../lib/api.ts';
import type { ReactNode } from 'react';

interface Model {
  slug: string;
  name: string;
  efforts: string[];
}

export function ModelPicker({
  id,
  instanceId,
  model = '',
  disabled,
  onChange,
  children,
  className,
}: {
  id: string;
  instanceId?: string;
  model?: string;
  disabled?: boolean;
  onChange: (model: string, efforts?: string[]) => void;
  children?: (efforts?: string[]) => ReactNode;
  className?: string;
}) {
  const [models, setModels] = useState<Model[]>([]);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    setModels([]);
    if (!instanceId) return;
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
  }, [instanceId]);

  const selected = models.find((m) => m.slug === model);
  const custom = manual || !!(model && !selected);
  return (
    <>
      <label className={className}>
        Model
        <select
          id={id}
          aria-label="Model"
          disabled={disabled}
          value={custom ? '@custom' : model}
          onChange={(event) => {
            const choice = event.target.value;
            setManual(choice === '@custom');
            const levels = models.find((m) => m.slug === choice)?.efforts;
            onChange(choice === '@custom' ? '' : choice, levels);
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
      {children?.(selected?.efforts)}
      {custom && (
        <label className={className || 'model-id'}>
          Custom model ID
          <input
            id={id + '-id'}
            disabled={disabled}
            required
            pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]*"
            maxLength={120}
            value={model}
            onChange={(event) => {
              setManual(true);
              onChange(event.target.value);
            }}
          />
        </label>
      )}
    </>
  );
}

export const reasoningLabels: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

export function ReasoningPicker({
  id,
  reasoning = '',
  levels,
  disabled,
  onChange,
  className,
}: {
  id: string;
  reasoning?: string;
  levels?: string[];
  disabled?: boolean;
  onChange: (reasoning: string) => void;
  className?: string;
}) {
  const efforts = levels?.length ? levels : Object.keys(reasoningLabels);
  return (
    <label className={className}>
      Reasoning effort
      <select
        id={id}
        disabled={disabled}
        value={reasoning}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Auto</option>
        {[...new Set([...efforts, reasoning])].filter(Boolean).map((level) => (
          <option key={level} value={level}>
            {reasoningLabels[level]}
          </option>
        ))}
      </select>
    </label>
  );
}
