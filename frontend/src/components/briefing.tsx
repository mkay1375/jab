import { useState } from 'react';
import {
  useQuery,
  useQueryClient,
  useMutation,
  useIsMutating,
} from '@tanstack/react-query';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleCheckBig,
  CircleDot,
  Clock,
  Copy,
  Info,
  Lightbulb,
  ListOrdered,
  SlidersHorizontal,
  Sparkles,
  TextQuote,
} from 'lucide-react';
import { post, request } from '../lib/api.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type {
  BriefingSettings,
  BriefingHistory,
  BriefingItem,
  BriefingStep,
  DailyBriefing,
  Instance,
  TaskEntry,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { BriefingLandscape } from './briefing-landscape.tsx';
import './briefing.css';

const levels = {
  Confirmed: {
    icon: CircleCheckBig,
    help: 'A direct request or requirement names this action.',
  },
  Likely: {
    icon: CircleDot,
    help: 'The evidence points to this step, but nobody requested it directly.',
  },
  Suggested: {
    icon: Lightbulb,
    help: 'A possible next move. Check the assumption before acting.',
  },
};
function Confidence({ level }: { level: BriefingStep['level'] }) {
  const { icon: LevelIcon, help } = levels[level];
  return (
    <span className={'brief-badge ' + level} title={help}>
      <LevelIcon size={13} />
      {level}
    </span>
  );
}
const dayLabel = (date: string) =>
  new Date(date + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
const time = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
const doneTitle = 'Done yesterday',
  openTitle = 'Still open',
  nextTitle = 'What’s next';
function copyText(report: DailyBriefing) {
  const section = (title: string, rows: BriefingItem[]) =>
    [
      '## ' + title,
      ...(rows.length
        ? rows.map(
            (t) =>
              '- ' +
              t.title +
              ' (' +
              t.project +
              ' · ' +
              t.state +
              ') — ' +
              t.detail,
          )
        : ['No items.']),
    ].join('\n');
  return [
    '# Daily briefing — ' + dayLabel(report.date),
    report.heading,
    report.lead,
    report.warning,
    section(doneTitle, report.done),
    section(openTitle, report.open),
    [
      '## ' + nextTitle,
      ...(report.next.length
        ? report.next.map(
            (t, i) =>
              `${i + 1}. ${t.level} — ${t.title} (${t.project}). ${t.detail}`,
          )
        : ['No suggested actions.']),
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface Props {
  settings?: BriefingSettings;
  instances: Instance[];
  project: string;
  projectName?: string;
  entries: TaskEntry[];
  openDetails: (entry: TaskEntry) => void;
  openSettings: () => void;
  notify: (message: string) => void;
}
type Dialog =
  | 'history'
  | 'confidence'
  | 'copy'
  | (BriefingItem & { level?: BriefingStep['level'] })
  | null;
const mutationKey = ['generate-briefing'];
export function BriefingView({
  settings,
  instances,
  project,
  projectName,
  entries,
  openDetails,
  openSettings,
  notify,
}: Props) {
  const instance = instances.find(
    (i) => i.id === settings?.instanceId && i.enabled,
  );
  const [date, setDate] = useState('');
  const [panel, setPanel] = useState<Dialog>(null);
  const close = () => setPanel(null);
  const dialog = useNativeDialog(!!panel, close);
  const selected = panel && typeof panel === 'object' ? panel : null;
  const entry = selected && entries.find((e) => e.task.id === selected.id);
  const client = useQueryClient();
  const queryKey = ['briefing', settings, project, instances];
  const history = useQuery({
    queryKey,
    enabled: !!instance,
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    queryFn: () =>
      request<BriefingHistory>('/api/briefing/history', post({ project })),
  });
  const generate = useMutation({
    mutationKey,
    // Never queue generation for a future reconnection or a changed scope.
    networkMode: 'always',
    gcTime: 0,
    mutationFn: () =>
      request<BriefingHistory>('/api/briefing/generate', post({ project })),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey });
      client.setQueriesData({ queryKey, type: 'active' }, result);
      setDate('');
    },
  });
  const busy = useIsMutating({ mutationKey }) > 0;
  const today = history.data?.today;
  const reports = history.data?.reports ?? [];
  const days = today
    ? [today, ...reports.map((r) => r.date).filter((d) => d !== today)]
    : [];
  const chosen = date && days.includes(date) ? date : today;
  const index = chosen ? days.indexOf(chosen) : -1;
  const report = reports.find((r) => r.date === chosen);
  const error = generate.error || history.error;
  const scope =
    projectName ||
    (settings?.other ? 'all enabled projects' : 'this instance’s projects');
  const context = [
    settings?.notes && 'task notes',
    settings?.chats && 'recent chat excerpts',
  ]
    .filter(Boolean)
    .join(' and ');
  const projectCount = new Set(
    report &&
      [...report.done, ...report.open, ...report.next].map((i) => i.project),
  ).size;
  function select(day: string) {
    setDate(day);
    generate.reset();
    close();
  }
  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(copyText(report));
      notify('Briefing copied.');
    } catch {
      setPanel('copy');
    }
  }
  function rows(title: string, items: BriefingItem[], done: boolean) {
    return (
      <section className="brief-panel">
        <header>
          {done ? (
            <CircleCheckBig size={19} className="brief-green" />
          ) : (
            <Clock size={19} className="brief-amber" />
          )}
          <h2>{title}</h2>
          <span className="lane-count">{items.length}</span>
        </header>
        {items.map((item, i) => (
          <button className="brief-row" key={i} onClick={() => setPanel(item)}>
            <span>
              <strong>{item.title}</strong>
              {!done && (
                <span className="brief-badge" data-state={item.state}>
                  {item.state}
                </span>
              )}
              <small>
                <span className="brief-project">{item.project}</span> ·{' '}
                {done && item.state + ' · '}
                {item.detail}
              </small>
            </span>
            {done && item.at !== null && <time>{time(item.at)}</time>}
            <ChevronRight size={15} />
          </button>
        ))}
        {!items.length && (
          <p className="brief-empty">
            {done
              ? 'No recorded completions yesterday.'
              : 'No open tasks in this briefing.'}
          </p>
        )}
      </section>
    );
  }
  return (
    <main className="main briefing">
      <div className="brief-toolbar">
        <h1>Daily briefing</h1>
        {chosen && (
          <div className="brief-dates">
            <button
              className="icon-btn"
              aria-label="Previous briefing"
              disabled={index >= days.length - 1 || busy}
              onClick={() => select(days[index + 1])}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              aria-label="Briefing history"
              title="Briefing history"
              disabled={busy}
              onClick={() => setPanel('history')}
            >
              <CalendarDays size={15} />
              {dayLabel(chosen)}
            </button>
            <button
              className="icon-btn"
              aria-label="Next briefing"
              disabled={index <= 0 || busy}
              onClick={() => select(days[index - 1])}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
        <div className="brief-tools">
          {report && (
            <button
              className="btn"
              aria-label="Copy briefing"
              onClick={() => void copy()}
            >
              <Copy size={15} />
              Copy
            </button>
          )}
          {instance && chosen === today && history.data && (
            <button
              className="btn primary"
              disabled={busy}
              aria-busy={busy}
              onClick={() => generate.mutate()}
              title={
                'Generate with ' +
                instance.name +
                ' · ' +
                scope +
                (context ? ' · Includes ' + context : '')
              }
            >
              {busy ? (
                <Icon name="refresh" className="spin" />
              ) : (
                <Sparkles size={16} />
              )}
              {busy ? 'Generating…' : report ? 'Regenerate' : 'Generate'}
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="brief-warning">
          {error.message}{' '}
          {history.error && (
            <button className="btn" onClick={() => void history.refetch()}>
              Retry
            </button>
          )}
        </p>
      )}
      <section className="brief-summary">
        <div className="brief-scenery">
          <BriefingLandscape />
        </div>
        <div>
          <h2>
            {report?.heading ||
              (!instance
                ? 'Set up your daily briefing'
                : busy
                  ? 'Generating your briefing…'
                  : history.isPending
                    ? 'Loading briefings…'
                    : 'Ready for today’s briefing?')}
          </h2>
          <p>
            {report?.lead ||
              (!instance
                ? 'Choose a Codex instance and the context to include.'
                : `Generate with ${instance.name} for ${scope}. Includes task activity${context ? ' and ' + context : ''}.`)}
          </p>
          {report && (
            <div className="brief-byline">
              <button onClick={openSettings} title="Change Codex instance">
                <Icon name="chatgpt" />
                {report.instance}
              </button>{' '}
              ·{' '}
              {projectName ||
                projectCount +
                  ' project' +
                  (projectCount === 1 ? '' : 's')}{' '}
              ·{' '}
              <time>
                <span>Generated at </span>
                {time(report.generatedAt)}
              </time>
            </div>
          )}
        </div>
      </section>
      {report && (
        <>
          {report.warning && (
            <p role="status" className="brief-warning">
              {report.warning}
            </p>
          )}
          <div className="brief-grid">
            <div className="brief-groups">
              {rows(doneTitle, report.done, true)}
              {rows(openTitle, report.open, false)}
            </div>
            <section
              className="brief-panel brief-next"
              data-balanced={
                report.next.length === 3 &&
                report.open.length + report.done.length <= 6
              }
            >
              <header>
                <ListOrdered size={20} />
                <h2>{nextTitle}</h2>
                <button
                  className="icon-btn"
                  aria-label="About confidence levels"
                  onClick={() => setPanel('confidence')}
                >
                  <Info size={16} />
                </button>
              </header>
              <ol>
                {report.next.map((step, i) => (
                  <li key={i}>
                    <button
                      className="brief-step"
                      onClick={() => setPanel(step)}
                    >
                      <span className="brief-number">{i + 1}</span>
                      <span>
                        <span className="brief-meta">
                          <Confidence level={step.level} />
                          <span className="brief-project">{step.project}</span>
                        </span>
                        <strong>{step.title}</strong>
                        <small>{step.detail}</small>
                        <span className="brief-source">
                          <TextQuote size={14} />
                          View evidence
                          <ChevronRight size={13} />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              {!report.next.length && (
                <p className="brief-empty">No suggested actions.</p>
              )}
            </section>
          </div>
        </>
      )}
      <footer>
        <button
          className={'btn ' + (instance ? 'quiet' : 'primary')}
          onClick={openSettings}
        >
          <SlidersHorizontal size={15} />
          Briefing settings
        </button>
      </footer>
      <dialog {...dialog} aria-labelledby="brief-dialog-title">
        <div className="dialog-head">
          <h2 id="brief-dialog-title">
            {panel === 'confidence'
              ? 'How confident is Codex?'
              : panel === 'copy'
                ? 'Copy briefing'
                : panel === 'history'
                  ? 'Briefing history'
                  : 'Evidence'}
          </h2>
          <button className="icon-btn" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">
          {panel === 'history' &&
            days.map((day) => (
              <button
                className="brief-row"
                key={day}
                onClick={() => select(day)}
              >
                {dayLabel(day)} {day === today ? ' · Today' : ''}{' '}
                {day === chosen && <Icon name="check" />}
              </button>
            ))}
          {panel === 'confidence' &&
            (Object.keys(levels) as BriefingStep['level'][]).map((level) => (
              <p key={level}>
                <Confidence level={level} /> {levels[level].help}
              </p>
            ))}
          {panel === 'copy' && report && (
            <textarea
              readOnly
              aria-label="Copy briefing manually"
              rows={10}
              value={copyText(report)}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
            />
          )}
          {selected && (
            <>
              <span className="brief-project">{selected.project}</span>
              <h3>{selected.title}</h3>
              <p>
                {selected.level && <Confidence level={selected.level} />}{' '}
                {selected.state}{' '}
                {selected.at !== null &&
                  ' · ' + new Date(selected.at).toLocaleString()}
              </p>
              <p>{selected.detail}</p>
              <h3>Source</h3>
              <p className="brief-evidence">{selected.evidence}</p>
              {entry && (
                <button
                  className="btn"
                  onClick={() => {
                    close();
                    openDetails(entry);
                  }}
                >
                  Task details
                </button>
              )}
            </>
          )}
        </div>
      </dialog>
    </main>
  );
}
