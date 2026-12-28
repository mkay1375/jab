import { useEffect, useRef, useState } from 'react';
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
  Clock,
  Copy,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { post, request } from '../lib/api.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type {
  BriefingSettings,
  CardClickPreference,
  BriefingHistory,
  BriefingItem,
  BriefingStep,
  DailyBriefing,
  Instance,
  TaskEntry,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import type { TaskActions } from '../lib/task-actions.ts';
import { BriefingProjects } from './briefing-projects.tsx';
import { BriefingLandscape } from './briefing-landscape.tsx';
import {
  BriefingReport,
  Confidence,
  copyText,
  period,
  time,
} from './briefing-report.tsx';
import {
  GenerateBriefing,
  ProjectGroups,
  ranges,
  type Generation,
  type GroupEdit,
} from './briefing-controls.tsx';
import './briefing.css';

interface Props {
  day: string;
  settings?: BriefingSettings;
  instances: Instance[];
  project: string;
  projectName?: string;
  entries: TaskEntry[];
  actions: TaskActions;
  cardClick: CardClickPreference;
  openDetails: (entry: TaskEntry) => void;
  openSettings: () => void;
  notify: (message: string) => void;
}
const titles = {
  history: 'Briefing history',
  copy: 'Copy briefing',
  generate: 'New briefing',
  regenerate: 'Regenerate briefing',
  groups: 'Project groups',
};
type Dialog =
  | keyof typeof titles
  | (BriefingItem & { level?: BriefingStep['level'] })
  | null;
const mutationKey = ['generate-briefing'];
const dayLabel = (day: string) =>
  new Date(day + 'T12:00:00').toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
const model = (report: DailyBriefing) =>
  report.model || report.requestedModel || 'Auto';

export function BriefingView({
  day,
  settings,
  instances,
  project,
  projectName,
  entries,
  actions,
  cardClick,
  openDetails,
  openSettings,
  notify,
}: Props) {
  const instance = instances.find(
    (i) => i.id === settings?.instanceId && i.enabled,
  );
  const [manualCopy, setManualCopy] = useState('');
  const [stamp, setStamp] = useState<number>();
  const [panel, setPanel] = useState<Dialog>(null);
  const close = () => setPanel(null);
  const dialog = useNativeDialog(!!panel, close);
  const selected = panel && typeof panel === 'object' ? panel : null;
  const selectedTime = selected?.at || selected?.updatedAt;
  const entry = selected && entries.find((e) => e.task.id === selected.id);
  const client = useQueryClient();
  const queryKey = [
    'briefing',
    settings?.instanceId,
    settings?.notes,
    settings?.chats,
    settings?.context ?? false,
    settings?.other,
    project,
    instances,
  ];
  const history = useQuery({
    queryKey,
    enabled: !!instance,
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    queryFn: () =>
      request<BriefingHistory>('/api/briefing/history', post({ project })),
  });
  // Refresh across midnight without remounting an open date or settings dialog.
  const previousDay = useRef(day);
  const { refetch } = history;
  useEffect(() => {
    if (previousDay.current !== day && instance) void refetch();
    previousDay.current = day;
  }, [day, instance, refetch]);
  const mutation = useMutation({
    mutationKey,
    networkMode: 'always',
    gcTime: 0,
    mutationFn: (body: Generation | GroupEdit) =>
      request<BriefingHistory>(
        '/api/briefing/' + ('names' in body ? 'groups' : 'generate'),
        post({ project, ...body }),
      ),
    onSuccess: async (result, body) => {
      await client.cancelQueries({ queryKey });
      client.setQueriesData({ queryKey, type: 'active' }, result);
      setStamp('names' in body ? body.generatedAt : undefined);
    },
  });
  const busy = useIsMutating({ mutationKey }) > 0;
  const reports = history.data?.reports ?? [];
  const index = Math.max(
    0,
    reports.findIndex((r) => r.generatedAt === stamp),
  );
  const report = reports[index];
  const error = mutation.error || history.error;
  const scope =
    projectName ||
    (settings?.other ? 'All enabled projects' : 'This instance’s projects');
  const context = [
    settings?.notes && 'task notes',
    settings?.context
      ? 'excerpts from open and resolved chats'
      : settings?.chats && 'recent chat excerpts',
  ]
    .filter(Boolean)
    .join(' and ');
  function select(r: DailyBriefing) {
    setStamp(r.generatedAt);
    mutation.reset();
    close();
  }
  function submit(body: Generation | GroupEdit) {
    close();
    mutation.mutate(body);
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify('Briefing copied.');
    } catch {
      setManualCopy(value);
      setPanel('copy');
    }
  }
  return (
    <main
      className={
        report?.narrative ? 'main briefing briefing-narrative' : 'main briefing'
      }
    >
      <div className="brief-toolbar">
        <h1>Daily briefing</h1>
        {report && (
          <div className="brief-dates">
            <button
              className="icon-btn"
              aria-label="Previous briefing"
              disabled={index >= reports.length - 1 || busy}
              onClick={() => select(reports[index + 1])}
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
              {dayLabel(report.date)}
            </button>
            <button
              className="icon-btn"
              aria-label="Next briefing"
              disabled={!index || busy}
              onClick={() => select(reports[index - 1])}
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
              onClick={() => void copy(copyText(report))}
            >
              <Copy size={15} />
              Copy
            </button>
          )}
          {report?.from != null && report.to != null && (
            <button
              className="btn"
              aria-label="Regenerate briefing"
              title="Regenerate briefing"
              disabled={busy}
              onClick={() => setPanel('regenerate')}
            >
              <RefreshCw size={15} />
            </button>
          )}
          {instance && history.data && (
            <button
              className="btn primary"
              disabled={busy}
              aria-busy={busy}
              onClick={() => setPanel('generate')}
            >
              {busy ? (
                <Icon name="refresh" className="spin" />
              ) : (
                <Sparkles size={16} />
              )}
              {busy
                ? mutation.variables && 'names' in mutation.variables
                  ? 'Saving…'
                  : 'Generating…'
                : 'New briefing'}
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
      {!report?.narrative && (
        <section className="brief-summary">
          <div className="brief-scenery">
            <BriefingLandscape />
          </div>
          <div>
            {report && (
              <div className="brief-byline">
                <Clock size={14} />
                <time
                  title={
                    'Generated ' + new Date(report.generatedAt).toLocaleString()
                  }
                >
                  {report.from != null && report.to != null
                    ? period(report.from, report.to)
                    : 'Generated at ' + time(report.generatedAt)}
                </time>
              </div>
            )}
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
                  : `The default range starts at midnight yesterday. ${instance.name} will use task activity${context ? ' and ' + context : ''}.`)}
            </p>
          </div>
        </section>
      )}
      {report && (
        <>
          {report.warning && (
            <p role="status" className="brief-warning">
              {report.warning}
            </p>
          )}
          {report.narrative ? (
            <BriefingProjects
              key={report.generatedAt}
              report={report}
              settings={settings}
              busy={busy}
              entries={entries}
              actions={actions}
              cardClick={cardClick}
              onOpenDetails={openDetails}
              onSelect={setPanel}
              onCopy={copy}
              onGroup={() => setPanel('groups')}
            />
          ) : (
            <BriefingReport
              key={report.generatedAt}
              report={report}
              settings={settings}
              busy={busy}
              onSelect={setPanel}
              onGroup={() => setPanel('groups')}
            />
          )}
        </>
      )}
      <footer>
        {report && (
          <span>
            <Icon name="chatgpt" />
            {report.instance}
            {report.groups && (
              <>
                {' '}
                · {model(report)}
                {' · ' + (report.reasoning || 'Auto')}
              </>
            )}
          </span>
        )}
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
            {typeof panel === 'string' ? titles[panel] : 'Evidence'}
          </h2>
          <button className="icon-btn" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        {(panel === 'generate' || panel === 'regenerate') &&
          instance &&
          settings &&
          history.data && (
            <GenerateBriefing
              history={history.data}
              settings={settings}
              instance={instance.name}
              scope={scope}
              regenerate={panel === 'regenerate' ? report : undefined}
              close={close}
              submit={submit}
              busy={busy}
              openSettings={openSettings}
            />
          )}
        {panel === 'groups' && report?.groups && (
          <ProjectGroups
            report={report}
            grouping={settings?.group !== false}
            close={close}
            submit={submit}
            busy={busy}
          />
        )}
        {panel === 'history' && (
          <div className="dialog-body">
            {reports.map((r, i) => (
              <button
                className="brief-row"
                key={r.generatedAt}
                onClick={() => select(r)}
              >
                <CalendarDays size={16} />
                <span>
                  <strong>
                    {dayLabel(r.date)} · {time(r.generatedAt)}
                  </strong>
                  <small>
                    {r.range
                      ? ranges[r.range as keyof typeof ranges]
                      : 'Daily briefing'}{' '}
                    · {r.instance}
                    {r.groups && ' · ' + model(r)}
                  </small>
                </span>
                {i === index && <Icon name="check" />}
              </button>
            ))}
          </div>
        )}
        {panel === 'copy' && report && (
          <div className="dialog-body">
            <textarea
              readOnly
              aria-label="Copy briefing manually"
              rows={10}
              value={manualCopy}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
            />
          </div>
        )}
        {selected && (
          <div className="dialog-body">
            <span className="brief-project">{selected.project}</span>
            <h3>{selected.title}</h3>
            <p>
              {selected.level && <Confidence level={selected.level} />}{' '}
              {selected.state}{' '}
              {selectedTime
                ? ' · ' + new Date(selectedTime).toLocaleString()
                : null}
            </p>
            {selected.detail && selected.state !== selected.detail && (
              <p>{selected.detail}</p>
            )}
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
          </div>
        )}
      </dialog>
    </main>
  );
}
