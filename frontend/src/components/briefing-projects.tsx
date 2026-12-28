import { useId, useMemo, useState } from 'react';
import {
  ArrowUpLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Folder,
  Search,
  Sparkles,
  TextQuote,
} from 'lucide-react';
import { taskClickActions } from '../../../public/card-click.js';
import type { TaskActions } from '../lib/task-actions.ts';
import type {
  BriefingItem,
  BriefingSettings,
  CardClickPreference,
  DailyBriefing,
  TaskEntry,
} from '../lib/types.ts';
import {
  copyProject,
  groupUpdates,
  period,
  phases,
} from './briefing-report.tsx';
import { Icon } from './icon.tsx';
import { TaskOpen } from './task-card.tsx';
import './briefing-projects.css';

type Project = ReturnType<typeof groupUpdates>['active'][number];
interface TaskLinks {
  cardClick: CardClickPreference;
  actions: TaskActions;
  onOpenDetails: (entry: TaskEntry) => void;
  onSelect: (item: BriefingItem) => void;
}
interface Props extends TaskLinks {
  report: DailyBriefing;
  settings?: BriefingSettings;
  busy: boolean;
  entries: TaskEntry[];
  onGroup: () => void;
  onCopy: (text: string) => void;
}

const filters = [
  ['all', 'همه'],
  ['related', 'مرتبط با متن'],
  ['running', 'در حال اجرا'],
] as const;
const statuses = new Map([
  ['Running', 'در حال اجرا'],
  ['Execution unverified', 'وضعیت اجرا نامشخص'],
  ['Open', 'باز'],
  ['Waiting for input', 'منتظر پاسخ'],
  ['Waiting for approval', 'منتظر تأیید'],
  ['Failed', 'ناموفق'],
  ['Last turn interrupted', 'متوقف‌شده'],
  ['PR open', 'درخواست تغییر باز'],
  ['Merged', 'ادغام شده'],
  ['Marked resolved', 'بسته‌شده'],
  ['Activity recorded', 'فعالیت ثبت شده'],
]);
const stamp = new Intl.DateTimeFormat('fa-IR-u-ca-gregory', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const updated = (item: BriefingItem) => item.updatedAt ?? item.at ?? 0;
const normalized = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ك', 'ک')
    .replaceAll('ي', 'ی')
    .replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[+digit])
    .replace(/[\u200c\s\u064b-\u065f]/g, '');

function matchesProject(group: Project, query: string) {
  return (
    normalized(group.name).includes(query) ||
    group.sources.some((s) => normalized(s.label).includes(query))
  );
}

function TaskRow({
  item,
  entry,
  links,
}: {
  item: BriefingItem;
  entry?: TaskEntry;
  links: TaskLinks;
}) {
  const { primary, alternate } = entry
    ? (taskClickActions(entry, links.cardClick) as {
        primary: CardClickPreference;
        alternate: CardClickPreference | null;
      })
    : { primary: null, alternate: null };
  const state = item.running
    ? 'Running'
    : item.state === 'Running'
      ? 'Activity recorded'
      : item.state;
  const content = (
    <>
      <span>
        <bdi>{item.title}</bdi>
      </span>
      <span className="story-status" data-state={state}>
        <bdi>{statuses.get(state) ?? state}</bdi>
      </span>
      <time>{updated(item) ? stamp.format(updated(item)) : ''}</time>
      {primary === 'codex' ? (
        <ArrowUpLeft size={16} />
      ) : (
        <ChevronLeft size={16} />
      )}
    </>
  );
  const evidence = () => links.onSelect(item);
  if (!entry || !primary)
    return (
      <div className="story-row">
        <button
          className="story-task"
          onClick={evidence}
          title="View saved evidence"
        >
          {content}
        </button>
      </div>
    );
  const shared = {
    entry,
    actions: links.actions,
    onOpenDetails: links.onOpenDetails,
    disabled: links.actions.pending.has(item.id),
  };
  return (
    <div className="story-row">
      <TaskOpen {...shared} className="story-task" action={primary} primary>
        {content}
      </TaskOpen>
      {alternate && (
        <TaskOpen {...shared} className="icon-btn" action={alternate}>
          <Icon name={alternate === 'codex' ? 'chatgpt' : 'details'} />
        </TaskOpen>
      )}
      <button
        className="icon-btn"
        title="View saved evidence"
        aria-label={'View saved evidence for ' + item.title}
        onClick={evidence}
      >
        <TextQuote size={16} />
      </button>
    </div>
  );
}

function ProjectCard({
  group,
  entries,
  links,
  initialOpen,
  query,
  onCopy,
}: {
  group: Project;
  entries: Map<string, TaskEntry>;
  links: TaskLinks;
  initialOpen: boolean;
  query: string;
  onCopy: Props['onCopy'];
}) {
  const { name, card, sources } = group;
  const id = useId();
  const [open, setOpen] = useState(initialOpen);
  const [filter, setFilter] = useState<(typeof filters)[number][0]>('all');
  const [search, setSearch] = useState('');
  const refs = new Set(card && phases.flatMap(([key]) => card[key].refs));
  // A merged PR may still have an open task. Prefer its current board state.
  const tasks = [...new Map(group.items.map((t) => [t.id, t])).values()].sort(
    (a, b) => updated(b) - updated(a),
  );
  const expanded = !!query || (open && tasks.length > 2);
  const latest = tasks.length && updated(tasks[0]);
  const term = normalized(search);
  // A merged PR and its still-open task share an ID. Search both titles
  // while displaying only the current task row.
  const searchTerm = query || (expanded ? term : '');
  const matches = searchTerm
    ? new Set(
        group.items
          .filter((item) => normalized(item.title).includes(searchTerm))
          .map((item) => item.id),
      )
    : null;
  let visible = tasks;
  if (query) {
    if (matches && !matchesProject(group, query)) {
      visible = tasks.filter((t) => matches.has(t.id));
    }
  } else if (expanded) {
    visible = tasks.filter(
      (t) =>
        (filter === 'all' ||
          (filter === 'running' ? t.running : refs.has(t.id))) &&
        (!matches || matches.has(t.id)),
    );
  } else {
    visible = tasks
      .sort(
        (a, b) =>
          Number(!!b.running) - Number(!!a.running) ||
          Number(refs.has(b.id)) - Number(refs.has(a.id)),
      )
      .slice(0, 2);
  }
  const labels = sources.map((s) => s.label).join(' · ');
  return (
    <article className="story-card" style={group.style} aria-labelledby={id}>
      <header>
        <span className="brief-glyph">
          <Folder size={21} />
        </span>
        <div>
          <h2 id={id}>
            <bdi>{name}</bdi>
          </h2>
          {name !== labels && (
            <small>
              <bdi>{labels}</bdi>
            </small>
          )}
        </div>
        <time>
          {!!latest && (
            <>
              <Clock size={14} />
              {stamp.format(latest)}
            </>
          )}
        </time>
        {card && (
          <button
            className="icon-btn"
            aria-label={'Copy ' + name + ' briefing'}
            title="Copy project briefing"
            onClick={() => onCopy(copyProject(group))}
          >
            <Copy size={17} />
          </button>
        )}
      </header>
      {card ? (
        <div className="story-sections">
          {phases.map(([key, title, PhaseIcon]) => (
            <section key={key} className={'story-' + key}>
              <h3>
                <PhaseIcon size={17} />
                {title}
              </h3>
              <p>{card[key].text}</p>
            </section>
          ))}
        </div>
      ) : (
        group.summary && (
          <p className="story-sections" dir="auto">
            {group.summary}
          </p>
        )
      )}
      <div className="story-list">
        <div className="story-list-head">
          <h3>تسک‌ها</h3>
          <span>{tasks.length.toLocaleString('fa-IR')}</span>
          {tasks.length > 2 && !query && (
            <button
              aria-controls={id + '-tasks'}
              aria-expanded={expanded}
              onClick={() => setOpen(!open)}
            >
              {expanded ? (
                <>
                  بستن فهرست کامل
                  <ChevronUp size={16} />
                </>
              ) : (
                <>
                  نمایش همه
                  <ChevronDown size={16} />
                </>
              )}
            </button>
          )}
        </div>
        {expanded && !query && (
          <div className="story-filter">
            <input
              type="search"
              value={search}
              placeholder="جست‌وجو در تسک‌ها"
              aria-label={'جست‌وجو در ' + name}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div role="group" aria-label="فیلتر وضعیت">
              {filters.map(([key, title]) => (
                <button
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {title}
                </button>
              ))}
            </div>
          </div>
        )}
        <div id={id + '-tasks'} className="story-results">
          {visible.map((item) => (
            <TaskRow
              key={item.id}
              item={item}
              entry={entries.get(item.id)}
              links={links}
            />
          ))}
          {!visible.length && (
            <p className="brief-empty" role="status">
              تسکی با این مشخصات پیدا نشد.
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

export function BriefingProjects({
  report,
  settings,
  busy,
  entries,
  onGroup,
  onCopy,
  ...links
}: Props) {
  const [search, setSearch] = useState('');
  const query = normalized(search);
  const { active, quiet } = useMemo(() => groupUpdates(report), [report]);
  const live = useMemo(
    () => new Map(entries.map((entry) => [entry.task.id, entry])),
    [entries],
  );
  const project = (group: Project) => (
    <ProjectCard
      key={group.sources[0].id + ':' + settings?.style}
      group={group}
      entries={live}
      links={links}
      onCopy={onCopy}
      initialOpen={settings?.style === 'detailed' && active.includes(group)}
      query={query}
    />
  );
  const matches = query
    ? [...active, ...quiet].filter(
        (g) =>
          matchesProject(g, query) ||
          g.items.some((t) => normalized(t.title).includes(query)),
      )
    : active;
  return (
    <>
      <div className="story-tools">
        <time
          title={'Generated ' + new Date(report.generatedAt).toLocaleString()}
        >
          <Clock size={14} />
          {report.from && report.to
            ? period(report.from, report.to)
            : report.date}
        </time>
        <label>
          <Search size={16} />
          <input
            aria-label="Search briefing tasks"
            type="search"
            placeholder="Search tasks"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          className="brief-link"
          disabled={busy}
          onClick={onGroup}
          title="Edit project groups"
        >
          <Sparkles size={15} />
          {report.group === false ? 'Group projects' : 'Grouped by Codex'}
        </button>
      </div>
      <div className="story-projects" dir="rtl" lang="fa">
        {matches.map(project)}
        {!matches.length && (
          <p className="brief-empty" role="status">
            {query
              ? 'تسکی با این مشخصات پیدا نشد.'
              : 'در این بازه تغییری ثبت نشده است.'}
          </p>
        )}
        {!query && !!quiet.length && (
          <details className="brief-quiet" open={settings?.quiet ?? false}>
            <summary>
              <ChevronRight size={15} />
              {quiet.length.toLocaleString('fa-IR')} پروژه بدون تغییر
            </summary>
            {quiet.map(project)}
          </details>
        )}
      </div>
    </>
  );
}
