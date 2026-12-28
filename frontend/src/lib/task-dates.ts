import type { Task, TaskEntry } from './types.ts';

// Store a user's local calendar date as an integer, so adding a day always
// advances one calendar day, including on 23- and 25-hour days.
const dayMs = 86_400_000;
export function localDay(ms: number) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / dayMs;
}
export const dayDate = (day: number) => new Date(day * dayMs);
export const isoDay = (day: number) => dayDate(day).toISOString().slice(0, 10);
export function monthStart(day: number, offset = 0) {
  const d = dayDate(day);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1) / dayMs;
}

const shortDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});
const withYear = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  dateStyle: 'medium',
});
export function dayText(day: number, year = false) {
  return (year ? withYear : shortDate).format(dayDate(day));
}

const presets = {
  Today: (day) => [day, day],
  Yesterday: (day) => [day - 1, day - 1],
  'Last 7 days': (day) => [day - 6, day],
  'Last 30 days': (day) => [day - 29, day],
  'This month': (day) => [monthStart(day), day],
  'Last month': (day) => [monthStart(day, -1), monthStart(day) - 1],
} satisfies Record<string, (day: number) => [number, number]>;
type PresetName = keyof typeof presets;
export const presetNames = Object.keys(presets) as PresetName[];
export const dateFields = ['Last activity', 'Created', 'Resolved'] as const;
type DateField = (typeof dateFields)[number];
export interface DateSelection {
  field: DateField;
  period: PresetName | [number, number] | null;
}
export const defaultDates: DateSelection = {
  field: 'Last activity',
  period: null,
};
export interface DateRange {
  field: DateField;
  start: number;
  end: number;
}

export function dateRange(
  { field, period }: DateSelection,
  today: number,
): DateRange | null {
  if (!period) return null;
  const [start, end] =
    typeof period === 'string' ? presets[period](today) : period;
  return { field, start, end };
}

export function dateLabel({ field, period }: DateSelection, today: number) {
  if (!period) return 'Any date';
  const prefix = field + ' · ';
  if (typeof period === 'string') return prefix + period;
  const [start, end] = period;
  const startYear = dayDate(start).getUTCFullYear();
  const endYear = dayDate(end).getUTCFullYear();
  const includeYear =
    startYear !== endYear || endYear !== dayDate(today).getUTCFullYear();
  if (start === end) return prefix + dayText(start, includeYear);
  if (monthStart(start) === monthStart(end))
    return (
      prefix +
      dayText(start) +
      '–' +
      dayDate(end).getUTCDate() +
      (includeYear ? ', ' + endYear : '')
    );
  return (
    prefix +
    dayText(start, startYear !== endYear) +
    ' – ' +
    dayText(end, includeYear)
  );
}

// Mirror native history visibility. A board-only edit or GitHub warning
// can change statusChangedAt without new activity in the chat.
function lastActivity(task: Task) {
  return Math.max(
    task.updatedAt ?? task.createdAt ?? 0,
    task.todoLinkedAt ?? 0,
  );
}

function resolutionTime(task: Task) {
  if (task.resolvedAt) return task.resolvedAt;
  if (task.pullState === 'merged' && task.mergedAt) {
    const merged = Date.parse(task.mergedAt);
    if (Number.isFinite(merged)) return merged / 1000;
  }
  if (task.autoResolve?.state === 'resolved' && task.autoResolve.deadline)
    return task.autoResolve.deadline / 1000;
  // Newly loaded history starts in Resolved without a resolution event.
  // An unrelated warning may set statusChangedAt even for these tasks.
  return undefined;
}

export function eventDay(
  { task, lane, children }: TaskEntry,
  field: DateField,
): number | null {
  let seconds: number | undefined;
  if (field === 'Created') seconds = task.createdAt;
  else if (field === 'Resolved') {
    if (lane !== 'resolved') return null;
    seconds = resolutionTime(task);
  } else {
    seconds = lastActivity(task);
    for (const child of children ?? [])
      seconds = Math.max(seconds, lastActivity(child.task));
  }
  return seconds && seconds > 0 && Number.isFinite(seconds)
    ? localDay(seconds * 1000)
    : null;
}
