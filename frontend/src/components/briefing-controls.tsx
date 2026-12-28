import { useState } from 'react';
import { CalendarRange, Info, Sparkles, Undo2 } from 'lucide-react';
import type {
  BriefingSettings,
  BriefingHistory,
  DailyBriefing,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { period } from './briefing-report.tsx';

const day = 86400000;
export const ranges = {
  yesterdayToNow: 'Start of yesterday to now',
  since: 'Since last briefing',
  day: 'Last 24 hours',
  yesterday: 'Yesterday',
  week: 'Last 7 days',
  custom: 'Custom dates',
};

export type Generation = {
  range: keyof typeof ranges;
  from?: string;
  to?: string;
  earlier: boolean;
  regenerate?: number;
};
export type GroupEdit = { generatedAt: number; names: Record<string, string> };

interface FormProps {
  close: () => void;
  busy: boolean;
}

interface GenerationProps extends FormProps {
  history: BriefingHistory;
  scope: string;
  instance: string;
  settings: BriefingSettings;
  regenerate?: DailyBriefing;
  openSettings: () => void;
  submit: (body: Generation) => void;
}

export function GenerateBriefing({
  history,
  scope,
  instance,
  settings,
  regenerate,
  openSettings,
  submit,
  close,
  busy,
}: GenerationProps) {
  const [range, setRange] = useState<Generation['range']>('yesterdayToNow');
  const [earlier, setEarlier] = useState(regenerate?.earlier ?? true);
  const [now] = useState(Date.now);
  // The history query may have run before midnight.
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const localDate = today.toLocaleDateString('sv-SE');
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const [from, setFrom] = useState(() => yesterday.toLocaleDateString('sv-SE'));
  const [to, setTo] = useState(localDate);
  const custom = range === 'custom';
  const rolling = regenerate
    ? !!regenerate.baseline && regenerate.to === history.baseline
    : range === 'since' || range === 'yesterdayToNow';
  const end = new Date(to + 'T23:59:59.999');
  const startAt =
    regenerate?.from ??
    {
      yesterdayToNow: +yesterday,
      since: history.baseline ? history.baseline + 1 : now - day,
      day: now - day,
      week: now - day * 7,
      yesterday: +yesterday,
      custom: +new Date(from + 'T00:00:00'),
    }[range];
  const endAt =
    regenerate && !rolling
      ? regenerate.to!
      : custom
        ? Math.min(+end, now)
        : range === 'yesterday'
          ? +today - 1
          : now;
  const valid = startAt > 0 && startAt <= endAt && (!custom || to <= localDate);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy)
          submit({
            range,
            earlier,
            ...(custom ? { from, to } : {}),
            ...(regenerate ? { regenerate: regenerate.generatedAt } : {}),
          });
      }}
    >
      <div className="dialog-body">
        <p>
          {scope} ·{' '}
          {settings.group === false
            ? 'Separate Codex projects'
            : 'Projects grouped by Codex'}
        </p>
        {regenerate ? (
          <p>
            {rolling
              ? 'Keep the original start time and include changes through now.'
              : 'Use the same time range again.'}{' '}
            This replaces the selected briefing.
          </p>
        ) : (
          <label className="form-field">
            Time range
            <select
              value={range}
              onChange={(e) => setRange(e.target.value as Generation['range'])}
            >
              {Object.entries(ranges)
                .filter(([id]) => history.baseline || id !== 'day')
                .map(([id, label]) => (
                  <option key={id} value={id}>
                    {id === 'since' && !history.baseline
                      ? 'Last 24 hours (first briefing)'
                      : label}
                  </option>
                ))}
            </select>
          </label>
        )}
        {custom && (
          <div className="form-grid">
            <label className="form-field">
              Start date
              <input
                type="date"
                required
                value={from}
                max={localDate}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label className="form-field">
              End date
              <input
                type="date"
                required
                value={to}
                min={from}
                max={localDate}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
          </div>
        )}
        <div className="brief-window" aria-live="polite">
          <strong>
            <CalendarRange size={17} />
            {valid
              ? period(startAt, endAt)
              : 'Choose valid dates ending today or earlier.'}
          </strong>
          {rolling
            ? '“Since last briefing” will start from this update.'
            : 'This recap won’t change the start of “Since last briefing”.'}
        </div>
        <label className="brief-toggle">
          <span>
            <strong>Include earlier requests</strong>
            <small>Show unresolved decisions from before this period.</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={earlier}
            onChange={(e) => setEarlier(e.target.checked)}
          />
        </label>
        <p>
          Codex will write one card per active project in Persian, then review
          and prioritize the cards.
          {endAt < now
            ? ' Past reports use recorded activity only.'
            : settings.context &&
              ' Project context includes open and resolved chat excerpts.'}
        </p>
        <div className="brief-config">
          <span>
            <Icon name="chatgpt" />
            {instance} · {settings.model || 'Auto'} ·{' '}
            {(settings.reasoning ?? 'medium') || 'Auto'}
          </span>
          <button type="button" className="brief-link" onClick={openSettings}>
            Change
          </button>
        </div>
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button className="btn primary" disabled={!valid || busy}>
          <Sparkles size={16} />
          {regenerate ? 'Regenerate' : 'Generate'}
        </button>
      </div>
    </form>
  );
}

export function ProjectGroups({
  report,
  grouping,
  submit,
  close,
  busy,
}: FormProps & {
  report: DailyBriefing;
  grouping: boolean;
  submit: (body: GroupEdit) => void;
}) {
  const { generatedAt } = report;
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      report.groups!.flatMap((g) => g.sources.map((s) => [s.id, g.name])),
    ),
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) submit({ generatedAt, names });
      }}
    >
      <div className="dialog-body">
        <p>
          {grouping
            ? 'Edits apply to this briefing and future briefings.'
            : 'Edits apply here. Enable grouping in settings to use them in future briefings.'}{' '}
          Your board stays unchanged.
        </p>
        <div className="brief-mapping">
          <span>Codex project</span>
          <span>Briefing group</span>
        </div>
        {report.groups!.flatMap((g) =>
          g.sources.map((source) => (
            <label className="brief-mapping" key={source.id}>
              {source.label}
              <input
                value={names[source.id]}
                onChange={(e) =>
                  setNames({ ...names, [source.id]: e.target.value })
                }
                required
                maxLength={120}
              />
            </label>
          )),
        )}
        <div className="brief-hint">
          <Info size={16} />
          Use the same name to merge projects or a new name to split one off.
        </div>
      </div>
      <div className="dialog-footer">
        <button
          type="button"
          className="btn quiet"
          disabled={busy}
          onClick={() => submit({ generatedAt, names: {} })}
          title="Restore Codex groups"
        >
          <Undo2 size={15} />
          Reset
        </button>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={busy || Object.values(names).some((name) => !name.trim())}
        >
          Apply groups
        </button>
      </div>
    </form>
  );
}
