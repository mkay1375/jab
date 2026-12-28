import type { CSSProperties } from 'react';
import {
  ChevronRight,
  CircleCheckBig,
  CircleDashed,
  CircleDot,
  Clock,
  Folder,
  Folders,
  Layers,
  Lightbulb,
  ListOrdered,
  MessageCircleQuestion,
  Sparkles,
  TextQuote,
} from 'lucide-react';
import type {
  BriefingSettings,
  BriefingGroup,
  BriefingCard,
  BriefingItem,
  BriefingStep,
  DailyBriefing,
} from '../lib/types.ts';

export const date = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    year:
      new Date(at).getFullYear() === new Date().getFullYear()
        ? undefined
        : 'numeric',
    month: 'short',
    day: 'numeric',
  });
export const time = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
export const period = (from: number, to: number) =>
  `${date(from)}, ${time(from)} – ${new Date(from).toDateString() === new Date(to).toDateString() ? '' : date(to) + ', '}${time(to)}`;

export function Confidence({ level }: { level: BriefingStep['level'] }) {
  const { icon: LevelIcon, help } = {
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
  }[level];
  return (
    <span className={'brief-badge ' + level} title={help}>
      <LevelIcon size={13} />
      {level}
    </span>
  );
}

// A merge and an open follow-up may refer to the same task. Keep both
// events in the evidence list but count the task only once in the summary.
export function groupUpdates(report: DailyBriefing) {
  const colors = [
    'var(--accent)',
    'var(--green)',
    'var(--purple)',
    'var(--blue)',
    'var(--amber)',
  ];
  const groups = (report.groups ?? []).map((group, i) => ({
    ...group,
    style: {
      '--project-color': colors[i % colors.length],
    } as CSSProperties,
    done: new Set<string>(),
    changed: new Set<string>(),
    running: new Set<string>(),
    waiting: new Set<string>(),
    items: [] as BriefingItem[],
  }));
  const bySource = new Map(
    groups.flatMap((g) => g.sources.map((s) => [s.id, g] as const)),
  );
  for (const item of report.done) {
    const group = bySource.get(item.sourceId!);
    group?.done.add(item.id);
    group?.changed.add(item.id);
    if (item.running) group?.running.add(item.id);
    group?.items.push(item);
  }
  for (const item of report.open) {
    const group = bySource.get(item.sourceId!);
    if (item.changed) group?.changed.add(item.id);
    if (item.running) group?.running.add(item.id);
    if (
      report.narrative &&
      report.earlier &&
      (item.state === 'Waiting for input' ||
        item.state === 'Waiting for approval')
    )
      group?.waiting.add(item.id);
    group?.items.push(item);
  }
  // A split or merge invalidates the prose. Keep live work and outstanding
  // decisions visible using only facts from the saved snapshot.
  for (const group of groups) {
    if (!group.card && (group.running.size || group.waiting.size)) {
      group.summary = [
        group.summary,
        group.running.size &&
          `هنگام تهیهٔ گزارش، ${group.running.size.toLocaleString('fa-IR')} تسک در حال اجرا بود.`,
        group.waiting.size &&
          `${group.waiting.size.toLocaleString('fa-IR')} تسک منتظر پاسخ یا تأیید بود.`,
      ]
        .filter(Boolean)
        .join(' ');
    }
  }
  const active = (g: (typeof groups)[number]) =>
    !!(g.card || g.changed.size || g.running.size || g.waiting.size);
  return {
    active: groups.filter(active),
    quiet: groups.filter((g) => !active(g)),
    bySource,
  };
}

export const phases = [
  ['done', 'انجام‌شده', CircleCheckBig],
  ['doing', 'در حال انجام', CircleDashed],
  ['next', 'گام پیشنهادی', Lightbulb],
] as const satisfies readonly [keyof BriefingCard, string, typeof Lightbulb][];

export function copyProject({ name, card, summary }: BriefingGroup) {
  const sections = card
    ? phases.map(([key, title]) => title + '\n' + card[key].text)
    : [summary];
  return ['## ' + name, ...sections].filter(Boolean).join('\n\n');
}

export function copyText(report: DailyBriefing) {
  const { active, bySource } = groupUpdates(report);
  const title =
    report.groups && report.from != null && report.to != null
      ? period(report.from, report.to)
      : report.date;
  if (report.narrative)
    return [
      '# Daily briefing — ' + title,
      report.warning,
      ...active.map(copyProject),
    ]
      .filter(Boolean)
      .join('\n\n');
  const legacy = (heading: string, items: BriefingItem[]) =>
    [
      '## ' + heading,
      ...items.map(
        (t) => `- ${t.title} (${t.project} · ${t.state}) — ${t.detail}`,
      ),
    ].join('\n');
  return [
    '# Daily briefing — ' + title,
    report.heading,
    report.lead,
    report.warning,
    ...(report.groups
      ? active.map((g) => g.name + ' — ' + g.summary)
      : [
          legacy('Done yesterday', report.done),
          legacy('Still open', report.open),
        ]),
    report.next.length &&
      [
        report.groups ? '## Needs your input' : '## What’s next',
        ...report.next.map(
          (t, i) =>
            `${i + 1}. ${bySource.get(t.sourceId!)?.name ?? t.project} — ${t.title}. ${t.detail}`,
        ),
      ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface ReportProps {
  report: DailyBriefing;
  settings?: BriefingSettings;
  busy: boolean;
  onSelect: (item: BriefingItem) => void;
  onGroup: () => void;
}

export function BriefingReport({
  report,
  settings,
  busy,
  onSelect,
  onGroup,
}: ReportProps) {
  const { active, quiet, bySource } = groupUpdates(report);
  function rows(items: BriefingItem[]) {
    return items.map((item, i) => {
      const updated = item.at || item.updatedAt;
      return (
        <button className="brief-row" key={i} onClick={() => onSelect(item)}>
          <span>
            <strong>{item.title}</strong>
            <small>
              {item.project} · {item.state}
              {item.detail && item.detail !== item.state && ' · ' + item.detail}
            </small>
          </span>
          {!!updated && <time>{date(updated)}</time>}
          <ChevronRight size={15} />
        </button>
      );
    });
  }
  function project(group: (typeof active)[number]) {
    const updated = group.changed.size - group.done.size;
    const visible = group.items.filter(
      (t) => !group.changed.size || group.changed.has(t.id),
    );
    const unchanged = group.items.length - visible.length;
    return (
      <details
        className="brief-group"
        key={group.sources[0].id}
        style={group.style}
        open={settings?.style === 'detailed' && group.changed.size > 0}
      >
        <summary>
          <span className="brief-glyph">
            {group.sources.length > 1 ? (
              <Folders size={19} />
            ) : (
              <Folder size={19} />
            )}
          </span>
          <span className="brief-group-body">
            <span className="brief-group-title">
              <strong>{group.name}</strong>
              <span className="brief-metrics">
                {group.done.size > 0 && (
                  <span className="brief-green">
                    <CircleCheckBig size={14} />
                    {group.done.size} done
                  </span>
                )}
                {updated > 0 && <span>{updated} updated</span>}
                {!group.changed.size && <span>{group.items.length} open</span>}
              </span>
            </span>
            {group.summary && (
              <span className="brief-description">{group.summary}</span>
            )}
          </span>
          <ChevronRight size={16} />
        </summary>
        <div className="brief-detail">
          <p>
            <Layers size={14} />
            {group.sources.map((s) => s.label).join(' · ')}
          </p>
          {rows(visible)}
          {unchanged > 0 && (
            <details className="brief-quiet">
              <summary>
                <ChevronRight size={15} />
                {unchanged} unchanged {unchanged === 1 ? 'task' : 'tasks'}
              </summary>
              {rows(group.items.filter((t) => !group.changed.has(t.id)))}
            </details>
          )}
        </div>
      </details>
    );
  }
  return (
    <div className="brief-grid">
      {report.groups ? (
        <section className="brief-panel brief-updates">
          <header>
            <Layers size={19} />
            <h2>Project updates</h2>
            <span className="lane-count">{active.length}</span>
            {!!report.groups.length && (
              <button
                className="brief-link"
                disabled={busy}
                onClick={onGroup}
                title="Edit project groups"
              >
                <Sparkles size={15} />
                {report.group === false ? 'Group projects' : 'Grouped by Codex'}
              </button>
            )}
          </header>
          {active.map(project)}
          {!active.length && (
            <p className="brief-empty">No tasks changed during this period.</p>
          )}
          {!!quiet.length && (
            <details className="brief-quiet" open={settings?.quiet ?? false}>
              <summary>
                <ChevronRight size={15} />
                {quiet.length} {quiet.length === 1 ? 'project' : 'projects'}{' '}
                with no changes
              </summary>
              {quiet.map(project)}
            </details>
          )}
        </section>
      ) : (
        <div className="brief-groups">
          <section className="brief-panel">
            <header>
              <CircleCheckBig size={19} className="brief-green" />
              <h2>Done yesterday</h2>
              <span className="lane-count">{report.done.length}</span>
            </header>
            {rows(report.done)}
          </section>
          <section className="brief-panel">
            <header>
              <Clock size={19} className="brief-amber" />
              <h2>Still open</h2>
              <span className="lane-count">{report.open.length}</span>
            </header>
            {rows(report.open)}
          </section>
        </div>
      )}
      <section className="brief-panel brief-next">
        <header>
          {report.groups ? (
            <MessageCircleQuestion size={20} className="brief-amber" />
          ) : (
            <ListOrdered size={20} />
          )}
          <h2>{report.groups ? 'Needs your input' : 'What’s next'}</h2>
          <span className="lane-count">{report.next.length}</span>
        </header>
        <ol>
          {report.next.map((step, i) => {
            const group = bySource.get(step.sourceId!);
            const requestAt = step.requestAt ?? step.updatedAt;
            return (
              <li key={step.id}>
                <button className="brief-step" onClick={() => onSelect(step)}>
                  <span className="brief-number">{i + 1}</span>
                  <span>
                    <span className="brief-meta" style={group?.style}>
                      <span className="brief-project">
                        {group?.name ?? step.project}
                      </span>
                      {report.groups ? (
                        (step.requestNew ?? step.changed) ? (
                          <span className="brief-green">New</span>
                        ) : (
                          <span className="brief-amber">
                            <Clock size={12} />
                            {requestAt ? 'Since ' + date(requestAt) : 'Earlier'}
                          </span>
                        )
                      ) : (
                        <Confidence level={step.level} />
                      )}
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
            );
          })}
        </ol>
        {!report.next.length && (
          <p className="brief-empty">No pending actions.</p>
        )}
      </section>
    </div>
  );
}
