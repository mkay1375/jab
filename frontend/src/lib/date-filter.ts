import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  board: Pick<BoardSnapshot, 'historySince' | 'historyStatus'> | undefined,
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
  // The native window slides at midnight. Refill a previously covered
  // selection once when its first day drops out. A failed refill stays
  // retryable, and editing a draft never extends the window.
  const coveredSince = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (draft || !range || expired || since === null) return;
    if (!missing) {
      coveredSince.current = since;
    } else if (coveredSince.current !== null && since > coveredSince.current) {
      coveredSince.current = null;
      void history.load(isoDay(range.start));
    }
  }, [draft, range, expired, since, missing, history.load]);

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
  const reset = useCallback(() => {
    coveredSince.current = null;
    preview(null);
    setApplied(defaultDates);
  }, []);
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
      coveredSince.current = null;
      setApplied(value);
      dismiss();
      retry();
    },
  };
}
