import { CalendarDays, ChevronRight, X } from 'lucide-react';
import type { DateFilter } from '../lib/date-filter.ts';
import {
  dayText,
  eventDay,
  isoDay,
  type DateRange,
} from '../lib/task-dates.ts';
import type { TaskEntry } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import './date-filter.css';

export function DateStamp({
  entry,
  field,
}: {
  entry: TaskEntry;
  field: DateRange['field'];
}) {
  const day = eventDay(entry, field);
  if (day === null) return null;
  const label = field + ' · ' + dayText(day, true);
  return (
    <time
      className="matched-date"
      title={label}
      aria-label={label}
      dateTime={isoDay(day)}
    >
      {dayText(day)}
    </time>
  );
}

export function DateRow({ dates }: { dates: DateFilter }) {
  return (
    <div className="dates-section">
      <button
        type="button"
        id="date-row"
        className={dates.range ? 'with-date' : ''}
        onClick={() => dates.show('date')}
      >
        <CalendarDays size={15} aria-hidden="true" />
        Date
        <span>{dates.label}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function DateChip({ dates }: { dates: DateFilter }) {
  return (
    <span className="date-chip">
      <button
        type="button"
        id="edit-dates"
        aria-label={'Edit date filter, ' + dates.label}
        aria-controls="status-panel"
        aria-expanded={dates.page === 'date'}
        onClick={() => dates.show('date')}
      >
        <CalendarDays size={14} aria-hidden="true" />
        {dates.label}
      </button>
      <button
        type="button"
        id="remove-date"
        aria-label="Remove date filter"
        title="Remove date filter"
        onClick={() => {
          dates.reset();
          document.getElementById('status-trigger')?.focus();
        }}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </span>
  );
}

export function DateCoverage({ dates }: { dates: DateFilter }) {
  if (!dates.status || !dates.range) return null;
  const { status, since, range } = dates;
  const failed = status === 'failed';
  if (status === 'preview') return null;
  return (
    <div
      className={'date-coverage' + (failed ? ' is-error' : '')}
      role="status"
    >
      {status === 'loading' ? (
        <>
          <Icon name="refresh" className="spin" />
          Loading older tasks…
        </>
      ) : status === 'expired' ? (
        <>
          Dates must be within the last 365 days.{' '}
          <button type="button" onClick={() => dates.show('date')}>
            Edit dates
          </button>
        </>
      ) : (
        <>
          <Icon name="attention" />
          <span>
            Results are incomplete.{' '}
            {since !== null &&
              since > range.start &&
              'History loaded since ' + dayText(since, true) + '.'}
          </span>
          <button type="button" onClick={dates.retry}>
            Retry
          </button>
        </>
      )}
    </div>
  );
}
