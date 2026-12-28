import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  dateFields,
  dateRange,
  dayDate,
  dayText,
  eventDay,
  monthStart,
  presetNames,
  type DateSelection,
} from '../lib/task-dates.ts';
import type { TaskEntry } from '../lib/types.ts';
import './date-editor.css';

interface Props {
  value: DateSelection;
  onChange: (selection: DateSelection) => void;
  today: number;
  entries: TaskEntry[];
}

const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const weekday = (day: number) => (dayDate(day).getUTCDay() + 6) % 7;
const monthLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});
const fullDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  dateStyle: 'long',
});

export function DateEditor({ value, onChange, today, entries }: Props) {
  const range = dateRange(value, today);
  const first = today - 365;
  const clamp = (day: number) => Math.max(first, Math.min(today, day));
  const [cursor, setCursor] = useState(range?.end ?? today);
  const [edit, setEdit] = useState<'start' | 'end' | 'second' | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const current = clamp(cursor);
  const month = monthStart(current);
  const nextMonth = monthStart(current, 1);
  const gridStart = month - weekday(month);
  const count = Math.max(35, Math.ceil((nextMonth - gridStart) / 7) * 7);
  const active = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);

  const hits = useMemo(() => {
    const counts = new Map<number, number>();
    for (const entry of entries) {
      const day = eventDay(entry, value.field);
      if (day !== null) counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return counts;
  }, [entries, value.field]);

  useLayoutEffect(() => {
    if (!value.period) {
      setCursor(today);
      setEdit(null);
      setHover(null);
    }
  }, [value.period, today]);

  useLayoutEffect(() => {
    if (focusDay.current) {
      focusDay.current = false;
      active.current?.focus();
    }
  });

  function go(day: number, focus = false) {
    focusDay.current = focus;
    setCursor(clamp(day));
    setHover(null);
  }

  function jumpMonth(step: number, focus = false) {
    const target = monthStart(month, step);
    const day = target + dayDate(current).getUTCDate() - 1;
    go(Math.min(day, monthStart(target, 1) - 1), focus);
  }

  function navigate(event: KeyboardEvent, day: number) {
    const shifts: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -weekday(day),
      End: 6 - weekday(day),
    };
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      jumpMonth(event.key === 'PageUp' ? -1 : 1, true);
    } else if (Object.hasOwn(shifts, event.key)) {
      event.preventDefault();
      const next = clamp(day + shifts[event.key]);
      go(next, true);
      if (edit) setHover(next);
    }
  }

  function changeEndpoint(key: 'start' | 'end') {
    setEdit(edit === key ? null : key);
    go(range?.[key] ?? today, true);
  }

  // The first click is a valid single-day selection. A second click can
  // extend it in either direction, including across month boundaries.
  const anchor = edit === 'start' ? range?.end : range?.start;
  function pick(day: number) {
    if (edit && anchor !== undefined) {
      onChange({
        ...value,
        period: [Math.min(anchor, day), Math.max(anchor, day)],
      });
      setEdit(null);
    } else {
      onChange({ ...value, period: [day, day] });
      setEdit('second');
    }
    go(day, true);
  }

  const preview = edit && anchor !== undefined && hover !== null;
  const start = preview ? Math.min(anchor, hover) : range?.start;
  const end = preview ? Math.max(anchor, hover) : range?.end;
  const length = range ? range.end - range.start + 1 : 0;
  const hint =
    edit === 'second'
      ? 'Choose an end date or press Done.'
      : edit
        ? 'Choose a new ' + edit + ' date.'
        : !range
          ? 'Pick a day or two dates for a range.'
          : null;

  return (
    <div className="filter-panel-body date-body">
      <div className="date-fields" role="group" aria-label="Filter tasks by">
        {dateFields.map((field) => (
          <button
            type="button"
            key={field}
            aria-pressed={field === value.field}
            onClick={() => onChange({ ...value, field })}
          >
            {field}
          </button>
        ))}
      </div>
      <div className="preset-dates" role="group" aria-label="Date shortcuts">
        {presetNames.map((period) => (
          <button
            type="button"
            key={period}
            aria-pressed={period === value.period}
            onClick={() => {
              const next = { ...value, period };
              onChange(next);
              setEdit(null);
              go(dateRange(next, today)?.end ?? today);
            }}
          >
            {period}
          </button>
        ))}
      </div>
      <div className="date-span" role="group" aria-label="Custom date range">
        <button
          type="button"
          aria-pressed={edit === 'start'}
          onClick={() => changeEndpoint('start')}
          aria-label={
            'Start date, ' +
            (range ? fullDate.format(dayDate(range.start)) : 'choose date')
          }
        >
          <span>From</span>
          {range ? dayText(range.start, true) : 'Start date'}
        </button>
        <ArrowRight size={14} aria-hidden="true" />
        <button
          type="button"
          aria-pressed={edit === 'end' || edit === 'second'}
          onClick={() => changeEndpoint('end')}
          aria-label={
            'End date, ' +
            (range && edit !== 'second'
              ? fullDate.format(dayDate(range.end))
              : 'choose date')
          }
        >
          <span>To</span>
          {range && edit !== 'second' ? dayText(range.end, true) : 'End date'}
        </button>
      </div>
      <div className="calendar-head">
        <h3 id="month-label" aria-live="polite">
          {monthLabel.format(dayDate(month))}
        </h3>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous month"
          onClick={() => jumpMonth(-1)}
          disabled={month <= first}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next month"
          onClick={() => jumpMonth(1)}
          disabled={nextMonth > today}
        >
          <ChevronRight size={16} />
        </button>
      </div>
      <div
        className="day-grid"
        role="group"
        aria-labelledby="month-label"
        onMouseLeave={() => setHover(null)}
      >
        {weekdays.map((d) => (
          <span key={d} aria-hidden="true">
            {d}
          </span>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const day = gridStart + i;
          const selectable = day >= first && day <= today;
          const tasks = hits.get(day) ?? 0;
          const date = dayDate(day);
          const label =
            fullDate.format(date) +
            (selectable
              ? ', ' + tasks + (tasks === 1 ? ' loaded task' : ' loaded tasks')
              : '');
          return (
            <button
              type="button"
              key={day}
              ref={day === current ? active : null}
              tabIndex={day === current ? 0 : -1}
              disabled={!selectable}
              title={label}
              aria-label={label}
              aria-pressed={!!range && day >= range.start && day <= range.end}
              aria-current={day === today ? 'date' : undefined}
              onMouseEnter={() => {
                if (edit) setHover(selectable ? day : null);
              }}
              onKeyDown={(event) => navigate(event, day)}
              onClick={() => pick(day)}
              className={[
                day < month || day >= nextMonth ? 'adjacent' : '',
                start !== undefined &&
                end !== undefined &&
                day >= start &&
                day <= end
                  ? 'in-range'
                  : '',
                day === start ? 'first-date' : '',
                day === end ? 'last-date' : '',
                tasks ? 'has-tasks' : '',
              ].join(' ')}
            >
              <span>{date.getUTCDate()}</span>
            </button>
          );
        })}
      </div>
      <div className="calendar-note">
        {!hint && <span className="days-key">Days with loaded tasks</span>}
        <span className={hint ? 'date-hint' : ''} aria-live="polite">
          {hint || length + (length === 1 ? ' day' : ' days')}
        </span>
      </div>
    </div>
  );
}
