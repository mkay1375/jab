const day = 86400000;
const sources = [
  [
    'web',
    'Workspace Web',
    'Workspace',
    'The compact list is ready for review.',
  ],
  [
    'shell',
    'Workspace Desktop',
    'Workspace',
    'The settings layout needs a decision.',
  ],
  ['keys', 'Shortcuts', 'Shortcuts', 'Keyboard navigation is in progress.'],
  [
    'docs',
    'Setup Guide',
    'Documentation',
    'The setup guide was marked resolved.',
  ],
  ['filters', 'Filters', 'Filters', ''],
];
function groupProjects(report, names) {
  const groups = new Map();
  for (const [id, label, group, summary] of sources) {
    const name = names[id]?.trim() || (report.group ? group : label);
    if (!groups.has(name)) groups.set(name, { name, summary: '', sources: [] });
    const result = groups.get(name);
    result.sources.push({ id, label });
    result.summary = [result.summary, summary].filter(Boolean).join(' ');
  }
  report.groups = [...groups.values()];
}
function syntheticBriefing(board, today, data, baseline, original) {
  const generatedAt = Date.now();
  const settings = board.briefing;
  const start = +new Date(today + 'T00:00:00');
  const range = original?.range || data.range;
  const from =
    original?.from ??
    {
      since: baseline ?? generatedAt - day,
      day: generatedAt - day,
      week: generatedAt - 7 * day,
      yesterday: start - day,
      custom: +new Date(data.from + 'T00:00:00'),
    }[range];
  const regular = original
    ? original.baseline && original.to === baseline
    : range === 'since';
  const to = regular
    ? generatedAt
    : (original?.to ??
      (range === 'yesterday'
        ? start - 1
        : range === 'custom'
          ? Math.min(generatedAt, +new Date(data.to + 'T23:59:59.999'))
          : generatedAt));
  const item = (id, sourceId, state, changed = true) => {
    const task = board.tasks.find((t) => t.id === id);
    return {
      id,
      sourceId,
      changed,
      updatedAt: changed ? to : from - day,
      title: task.title,
      project: sources.find((s) => s[0] === sourceId)[1],
      state,
      detail: state,
      evidence: task.codexStatus,
      at: state === 'Marked resolved' ? to : null,
    };
  };
  const open = [
    item('demo-waiting', 'shell', 'Waiting for input'),
    item('demo-complete', 'web', 'PR open', false),
    item('demo-running', 'keys', 'Running'),
    item('demo-later', 'filters', 'On hold', false),
  ];
  return {
    date: today,
    generatedAt,
    from,
    to,
    range,
    earlier: data.earlier,
    baseline: regular,
    instance: 'Codex',
    group: settings.group !== false,
    requestedModel: settings.model || '',
    reasoning: settings.reasoning ?? 'medium',
    heading: 'The settings review needs your input',
    lead: data.earlier
      ? 'One new request and one pending review.'
      : 'One new request.',
    warning: '',
    done: [item('demo-resolved', 'docs', 'Marked resolved')],
    open,
    next: [
      {
        ...open[0],
        level: 'Confirmed',
        title: 'Choose how settings should open',
        detail: 'Codex needs a choice between a dialog and a side panel.',
      },
      ...(data.earlier
        ? [
            {
              ...open[1],
              changed: true,
              requestNew: false,
              requestAt: open[1].updatedAt,
              updatedAt: to,
              level: 'Likely',
              title: 'Review the compact list',
              detail: 'PR #42 is open. Check the narrow layout before merging.',
            },
          ]
        : []),
    ],
  };
}

export function briefingRequest(board, history, path, data) {
  const today = new Date().toLocaleDateString('sv-SE');
  if (!history.has(data.project))
    history.set(data.project, { reports: [], names: {} });
  const scope = history.get(data.project);
  const baseline = () => scope.reports.find((r) => r.baseline)?.to;
  if (path.endsWith('/generate')) {
    const original = scope.reports.find(
      (r) => r.generatedAt === data.regenerate,
    );
    const report = syntheticBriefing(board, today, data, baseline(), original);
    groupProjects(report, scope.names);
    scope.reports = [report, ...scope.reports.filter((r) => r !== original)];
  }
  if (path.endsWith('/groups')) {
    const report = scope.reports.find(
      (r) => r.generatedAt === data.generatedAt,
    );
    scope.names = data.names;
    groupProjects(report, scope.names);
  }
  return { today, baseline: baseline(), reports: scope.reports };
}
