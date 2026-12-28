import { useMemo, useState } from 'react';
import {
  dateLabel,
  dateRange,
  defaultDates,
  isoDay,
  localDay,
  type DateSelection,
} from './task-dates.ts';
import type { BoardSnapshot } from './types.ts';
import type { useBoardHistory } from './board-history.ts';

type Page = 'filters' | 'date';
export type DateFilter = ReturnType<typeof useDateFilter>;

export function useDateFilter(
  today: number,
  board: BoardSnapshot | undefined,
  history: Pick<ReturnType<typeof useBoardHistory>, 'load' | 'busy'>,
) {
  const [page, show] = useState<Page | null>(null);
  const [applied, setApplied] = useState(defaultDates);
  const [draft, preview] = useState<DateSelection | null>(null);
  const value = draft ?? applied;
  const range = useMemo(() => dateRange(value, today), [value, today]);
  const since = board ? localDay(board.historySince * 1000) : null;
  const missing = range && since !== null && range.start < since;
  const expired = range && range.start < today - 365;
  const needsHistory =
    range && !expired && (missing || board?.historyStatus === 'failed');
  const status = !range
    ? null
    : expired
      ? 'expired'
      : draft && needsHistory
        ? 'preview'
        : !board || history.busy
          ? 'loading'
          : needsHistory
            ? 'failed'
            : null;
  function retry() {
    if (needsHistory) void history.load(isoDay(range.start));
  }
  function dismiss() {
    preview(null);
    show(null);
  }
  function reset() {
    preview(null);
    setApplied(defaultDates);
  }
  return {
    today,
    page,
    show,
    value,
    range,
    status,
    since,
    preview,
    reset,
    dismiss,
    retry,
    label: dateLabel(value, today),
    canApply: !range || (!!board && !expired),
    confirm() {
      setApplied(value);
      dismiss();
      retry();
    },
  };
}
