import { expect, it } from 'vitest';
import {
  dateLabel,
  dateRange,
  defaultDates,
  eventDay,
  isoDay,
  localDay,
  type DateSelection,
} from './task-dates.ts';
import type { Task, TaskEntry } from './types.ts';

function entry(task: Partial<Task>, lane = 'open'): TaskEntry {
  return {
    kind: 'chat',
    lane,
    task: { id: 'example', instanceId: 'demo', title: 'Review', ...task },
    status: { kind: 'complete', label: 'Turn completed', icon: 'check' },
  };
}

it('uses inclusive local calendar days across daylight saving and leap years', () => {
  const today = localDay(+new Date(2024, 2, 11, 0, 15));
  const period = (period: DateSelection['period']) => {
    const range = dateRange({ field: 'Last activity', period }, today)!;
    return [isoDay(range.start), isoDay(range.end)];
  };
  expect(isoDay(localDay(+new Date(2024, 2, 10, 23, 59)))).toBe('2024-03-10');
  expect(period('Today')).toEqual(['2024-03-11', '2024-03-11']);
  expect(period('Yesterday')).toEqual(['2024-03-10', '2024-03-10']);
  expect(period('Last 7 days')).toEqual(['2024-03-05', '2024-03-11']);
  expect(period('Last 30 days')).toEqual(['2024-02-11', '2024-03-11']);
  expect(period('This month')).toEqual(['2024-03-01', '2024-03-11']);
  expect(period('Last month')).toEqual(['2024-02-01', '2024-02-29']);
});

it('advances relative ranges at midnight and keeps custom dates fixed across New Year', () => {
  const end = localDay(+new Date(2027, 0, 1));
  const preset: DateSelection = { field: 'Created', period: 'Today' };
  const custom: DateSelection = { field: 'Created', period: [end - 1, end] };
  expect(dateRange(defaultDates, end)).toBeNull();
  expect(dateRange(preset, end + 1)?.start).toBe(end + 1);
  expect(dateRange(custom, end + 1)).toEqual({
    field: 'Created',
    start: end - 1,
    end,
  });
  expect(dateLabel(custom, end)).toBe('Created · Dec 31, 2026 – Jan 1, 2027');
  expect(dateLabel(preset, end)).toBe('Created · Today');
});

it('counts chat activity, linked Todos and children independently of board status changes', () => {
  const at = +new Date(2026, 0, 6, 12) / 1000;
  const day = localDay(at * 1000);
  const task = entry({
    createdAt: at,
    updatedAt: at + 86400,
    statusChangedAt: at + 604800,
  });
  expect(eventDay(task, 'Last activity')).toBe(day + 1);
  task.task.todoLinkedAt = at + 2 * 86400;
  expect(eventDay(task, 'Last activity')).toBe(day + 2);
  task.children = [entry({ updatedAt: at + 3 * 86400 })];
  expect(eventDay(task, 'Last activity')).toBe(day + 3);
  expect(eventDay(task, 'Created')).toBe(day);
  expect(eventDay(entry({ updatedAt: at }), 'Created')).toBeNull();
});

it('requires a current resolution and prefers the actual event to later status changes', () => {
  const at = +new Date(2026, 0, 6, 12);
  const day = localDay(at);
  const resolved = (task: Partial<Task>) =>
    eventDay(entry(task, 'resolved'), 'Resolved');
  expect(eventDay(entry({ resolvedAt: at / 1000 }), 'Resolved')).toBeNull();
  expect(
    resolved({
      manualDone: true,
      updatedAt: at / 1000,
      turn: { id: 'old', completedAt: at },
    }),
  ).toBeNull();
  expect(
    resolved({ resolvedAt: at / 1000, statusChangedAt: at / 1000 + 86400 }),
  ).toBe(day);
  expect(resolved({ manualDone: true, statusChangedAt: at / 1000 })).toBeNull();
  expect(
    resolved({ pullState: 'merged', mergedAt: new Date(at).toISOString() }),
  ).toBe(day);
  expect(
    resolved({
      autoResolve: { state: 'resolved', turnId: 'one', deadline: at },
    }),
  ).toBe(day);
});
