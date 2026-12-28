const day = 86400000;
const sources = [
  ['web', 'Workspace Web', 'Workspace'],
  ['shell', 'Workspace Desktop', 'Workspace'],
  ['keys', 'Shortcuts', 'Shortcuts'],
  ['docs', 'Setup Guide', 'Documentation'],
  ['filters', 'Filters', 'Filters'],
];
const inactive = { text: 'هنگام تهیهٔ گزارش، تسکی در حال اجرا نبود.', refs: [] };
const cards = {
  Workspace: {
    done: {
      text: 'می‌خواستیم مرور کارهای روزانه روی صفحه‌های کوچک راحت‌تر شود. در طرح اول، با باز کردن تنظیمات نام بعضی از تسک‌ها از دید خارج می‌شد. این بار یک فهرست فشرده ساختیم و جای تنظیمات را در دو حالت امتحان کردیم. وقتی پنجره کنار فهرست باز می‌شد، کاربر می‌توانست نتیجهٔ تغییرات را همان لحظه ببیند. در پنجره‌های باریک، نمایش تنظیمات روی فهرست جای بیشتری برای خواندن عنوان‌ها باقی می‌گذاشت.',
      refs: ['demo-complete', 'archived-layout'],
    },
    doing: inactive,
    next: {
      text: 'بهتر است پیش از انتخاب طرح نهایی، خوانایی عنوان‌های بلند را هم در هر دو اندازهٔ پنجره بررسی کنیم.',
      refs: ['demo-waiting'],
    },
  },
  Shortcuts: {
    done: {
      text: 'برای جابه‌جایی سریع‌تر بین تسک‌ها، حرکت با کلیدهای جهت را به فهرست اضافه کردیم. پس از بستن جزئیات هم نشانگر به همان ردیف برمی‌گردد.',
      refs: ['demo-running'],
    },
    doing: {
      text: 'داریم بررسی می‌کنیم که بعد از فیلتر کردن فهرست، نشانگر روی کدام ردیف قرار می‌گیرد.',
      refs: ['demo-running'],
    },
    next: {
      text: 'می‌توانیم همین رفتار را در حالتی که فهرست خالی می‌شود هم امتحان کنیم.',
      refs: ['demo-running'],
    },
  },
  Documentation: {
    done: {
      text: 'مراحل نصب را از ابتدا روی یک دستگاه تازه امتحان کردیم و دو پیش‌نیاز جاافتاده را به راهنمای شروع اضافه کردیم.',
      refs: ['demo-resolved'],
    },
    doing: inactive,
    next: {
      text: 'می‌توانیم از یک همکار بخواهیم نصب را فقط با خواندن راهنما انجام دهد.',
      refs: ['demo-resolved'],
    },
  },
};
function groupProjects(report, names) {
  const groups = new Map();
  for (const [id, label, group] of sources) {
    const name = names[id]?.trim() || (report.group ? group : label);
    if (!groups.has(name)) groups.set(name, { name, summary: '', sources: [] });
    groups.get(name).sources.push({ id, label });
  }
  for (const g of groups.values()) {
    const unchanged = Object.keys(cards).find(
      (key) =>
        sources
          .filter((source) => source[2] === key)
          .map((source) => source[0])
          .join() === g.sources.map((source) => source.id).join(),
    );
    if (unchanged) g.card = cards[unchanged];
    else if (g.sources.some((source) => source.id !== 'filters'))
      g.summary = 'Project membership changed.';
  }
  report.groups = [...groups.values()];
}
function syntheticBriefing(board, today, data, baseline, original) {
  const generatedAt = Date.now();
  const settings = board.briefing;
  const start = new Date(today + 'T00:00:00');
  const yesterday = new Date(start);
  yesterday.setDate(yesterday.getDate() - 1);
  const range = original?.range || data.range;
  const from =
    original?.from ??
    {
      yesterdayToNow: +yesterday,
      since: baseline ? baseline + 1 : generatedAt - day,
      day: generatedAt - day,
      week: generatedAt - 7 * day,
      yesterday: +yesterday,
      custom: +new Date(data.from + 'T00:00:00'),
    }[range];
  const regular = original
    ? original.baseline && original.to === baseline
    : range === 'since' || range === 'yesterdayToNow';
  const to = regular
    ? generatedAt
    : (original?.to ??
      (range === 'yesterday'
        ? +start - 1
        : range === 'custom'
          ? Math.min(generatedAt, +new Date(data.to + 'T23:59:59.999'))
          : generatedAt));
  const item = (id, sourceId, state, changed = true) => {
    const task = board.tasks.find((t) => t.id === id);
    return {
      id,
      sourceId,
      changed,
      running: state === 'Running',
      pending: state === 'Waiting for input',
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
    item('demo-complete', 'web', 'PR open'),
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
    narrative: true,
    heading: '',
    lead: '',
    warning: '',
    done: [
      item('demo-resolved', 'docs', 'Marked resolved'),
      {
        id: 'archived-layout',
        sourceId: 'web',
        changed: true,
        updatedAt: to - 60000,
        title: 'بررسی چیدمان فهرست در صفحه‌های کوچک',
        project: 'Workspace Web',
        state: 'Activity recorded',
        detail: 'Activity recorded',
        evidence: 'The narrow layout was checked.',
        at: null,
      },
    ],
    open,
    next: [],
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
