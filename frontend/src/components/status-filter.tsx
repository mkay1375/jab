import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  entryStatusKey,
  taskStatusFilters,
} from '../../../public/board-model.js';
import { MessageSquareText, MessagesSquare, Sparkles, Tag } from 'lucide-react';
import { useTags } from '../lib/task-tags.ts';
import { Pill } from './tag-pill.tsx';
import { ManageButton } from './tag-manager.tsx';
import '../tag-filters.css';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import type { Instance, TaskEntry, TaskTag } from '../lib/types.ts';

interface SelectionProps {
  statuses: string[] | null;
  onChange: (statuses: string[] | null) => void;
}
interface StatusFilterProps extends SelectionProps {
  entries: TaskEntry[];
  visibleCount: number;
  instances: Instance[];
  instance: string;
  onInstanceChange: (instance: string) => void;
  chatOrigin?: {
    value: string;
    entries: TaskEntry[];
    change: (value: string) => void;
  };
  showOrphans: boolean;
  onOrphansChange: (value: boolean) => void;
  graphFilters?: {
    onlyLinked: boolean;
    changeLinked: (value: boolean) => void;
    openOnly: boolean;
    changeOpen: (value: boolean) => void;
  };
  today: boolean;
  onTodayChange: (today: boolean) => void;
  onReset: () => void;
}
const ids = taskStatusFilters.map((status) => status.id);
const selection = (statuses: string[] | null) =>
  statuses === null ? ids : ids.filter((id) => statuses.includes(id));
const normalize = (statuses: string[]) =>
  statuses.length === ids.length ? null : statuses;
const total = (count: number) => `${count} ${count === 1 ? 'task' : 'tasks'}`;
const focusTrigger = () => document.getElementById('status-trigger')?.focus();

const untagged: TaskTag = { id: 'none', name: 'Untagged', color: 'Gray' };

function TagMatch() {
  const { match, setMatch } = useTags();
  return (
    <select
      className="tag-match"
      aria-label="Match selected tags"
      value={match}
      onChange={(event) =>
        setMatch(event.target.value === 'all' ? 'all' : 'any')
      }
    >
      <option value="any">Match any</option>
      <option value="all">Match all</option>
    </select>
  );
}

function TagOptions({
  query,
  setQuery,
}: {
  query: string;
  setQuery: (query: string) => void;
}) {
  const { tags, tagIds, tagEntries, chooseTag, clearTags } = useTags();
  const search = tags.length > 7 ? query.trim().toLowerCase() : '';
  const shown = [...tags, untagged].filter((tag) =>
    tag.name.toLowerCase().includes(search),
  );
  const counts = new Map<string, number>();
  for (const { task } of tagEntries) {
    for (const id of task.tagIds?.length ? task.tagIds : [untagged.id]) {
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return (
    <>
      <div className="tag-label">
        <h3 className="panel-label" id="filter-tags-title">
          Tags
        </h3>
        {tagIds.length > 0 && (
          <button type="button" className="reset-statuses" onClick={clearTags}>
            Clear tags
          </button>
        )}
        <TagMatch />
      </div>
      {tags.length > 7 && (
        <input
          className="filter-tag-search"
          aria-label="Find tags"
          placeholder="Find tags…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div
        className="filter-tags"
        role="group"
        aria-labelledby="filter-tags-title"
      >
        {shown.map((tag) => (
          <label
            key={tag.id}
            title={tag.name}
            className={'status-option' + (tag === untagged ? ' no-tags' : '')}
          >
            <input
              type="checkbox"
              aria-label={tag.name}
              checked={tagIds.includes(tag.id)}
              onChange={() => chooseTag(tag.id)}
            />
            <Pill tag={tag} />
            <span className="option-count">{counts.get(tag.id) || 0}</span>
          </label>
        ))}
        {!shown.length && <p role="status">No matching tags</p>}
      </div>
    </>
  );
}

function ChatOriginFilter({
  value,
  entries,
  change,
}: NonNullable<StatusFilterProps['chatOrigin']>) {
  const generated = entries.filter(({ task }) => task.codexGenerated).length;
  return (
    <div role="group" aria-labelledby="origin-title">
      <h3 className="panel-label" id="origin-title">
        Chat origin
      </h3>
      {[
        {
          id: '',
          name: 'All chats',
          Glyph: MessagesSquare,
          count: entries.length,
        },
        {
          id: 'personal',
          name: 'Your chats',
          Glyph: MessageSquareText,
          count: entries.length - generated,
        },
        {
          id: 'generated',
          name: 'Codex-generated',
          Glyph: Sparkles,
          count: generated,
        },
      ].map(({ id, name, Glyph, count }) => (
        <button
          key={id}
          type="button"
          className="status-option origin-option"
          aria-pressed={value === id}
          aria-label={name}
          onClick={() => change(id)}
        >
          <Glyph className="icon" aria-hidden="true" />
          {name}
          <span className="option-count">{count}</span>
        </button>
      ))}
    </div>
  );
}

export function StatusFilter({
  entries,
  visibleCount,
  statuses,
  onChange,
  instances,
  instance,
  onInstanceChange,
  chatOrigin,
  graphFilters,
  today,
  onTodayChange,
  showOrphans,
  onOrphansChange,
  onReset,
}: StatusFilterProps) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { tags, tagIds } = useTags();
  const hasTags = tags.length > 0;
  const selected = selection(statuses);
  const active = selected.length !== ids.length;
  const filterCount =
    Number(active) +
    Number(tagIds.length > 0) +
    Number(Boolean(instance)) +
    Number(Boolean(chatOrigin?.value)) +
    Number(graphFilters?.onlyLinked ?? false) +
    Number(graphFilters?.openOnly ?? false) +
    Number(today) +
    Number(showOrphans);
  const counts = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const entry of entries) {
    const id = entryStatusKey(entry);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  function position() {
    if (!panel.current || !trigger.current || panel.current.hidden) return;
    const style = panel.current.style;
    style.left = '0px';
    style.top = '44px';
    style.bottom = 'auto';
    const bounds = panel.current.getBoundingClientRect();
    if (bounds.right > innerWidth - 16)
      style.left = `${innerWidth - 16 - bounds.right}px`;
    const below = innerHeight - bounds.top - 16;
    const above = trigger.current.getBoundingClientRect().top - 24;
    if (below < 220 && above > below) {
      style.top = 'auto';
      style.bottom = '44px';
      style.maxHeight = `${Math.max(180, above)}px`;
    } else style.maxHeight = `${Math.max(180, below)}px`;
  }
  function close(returnFocus = true) {
    setOpen(false);
    setQuery('');
    if (returnFocus) trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = active && selected.length > 0;
  }, [active, selected.length]);
  useLayoutEffect(() => {
    if (open) {
      position();
      panel.current
        ?.querySelector<HTMLElement>(
          '.filter-tag-search, .filter-tags input, #today-only',
        )
        ?.focus({ preventScroll: true });
      const body = panel.current?.querySelector('.filter-panel-body');
      if (body) body.scrollTop = 0;
    }
  }, [open]);
  useLayoutEffect(() => {
    if (open) position();
  }, [entries, visibleCount, statuses, open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('select')?.matches(':open')
      )
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', position);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', position);
    };
  }, [open]);
  function toggle(id: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    onChange(normalize(ids.filter((id) => next.has(id))));
  }
  return (
    <div ref={root} className="status-filter" id="status-filter">
      <button
        ref={trigger}
        type="button"
        className={`status-trigger${filterCount ? ' filtered' : ''}`}
        id="status-trigger"
        aria-expanded={open}
        aria-controls="status-panel"
        aria-label={filterCount ? `Filters, ${filterCount} active` : 'Filters'}
        onClick={() => {
          if (open) close();
          else {
            const display =
              document.querySelector<HTMLDetailsElement>('#display-settings');
            if (display) display.open = false;
            setOpen(true);
          }
        }}
      >
        <Icon name="filter" />
        <span>Filters</span>
        <span
          className="selection-count"
          id="status-selection-count"
          hidden={!filterCount}
        >
          {filterCount}
        </span>
        <Icon name="chevron" className="trigger-chevron" />
      </button>
      <section
        ref={panel}
        className="status-panel"
        id="status-panel"
        aria-labelledby="status-panel-title"
        hidden={!open}
      >
        <header className="status-panel-head">
          <h2 id="status-panel-title">Filters</h2>
          <Button
            variant="icon"
            id="close-status"
            aria-label="Close filters"
            onClick={() => close()}
          >
            <Icon name="close" />
          </Button>
        </header>
        <div className="filter-panel-body">
          {open && hasTags && <TagOptions query={query} setQuery={setQuery} />}
          <ManageButton beforeOpen={() => close()} />
          {graphFilters && (
            <>
              <label className="today">
                <span>Only linked tasks</span>
                <input
                  type="checkbox"
                  checked={graphFilters.onlyLinked}
                  onChange={(event) =>
                    graphFilters.changeLinked(event.target.checked)
                  }
                />
              </label>
              <label className="today">
                <span>Open column only</span>
                <input
                  type="checkbox"
                  checked={graphFilters.openOnly}
                  onChange={(event) =>
                    graphFilters.changeOpen(event.target.checked)
                  }
                />
              </label>
            </>
          )}
          <label className="today">
            <span>Hide older resolved chats</span>
            <input
              id="today-only"
              type="checkbox"
              checked={today}
              onChange={(event) => onTodayChange(event.target.checked)}
            />
          </label>
          <label
            className="today"
            title="Include attached chats whose parent is unavailable"
          >
            <span>Orphan Tasks</span>
            <input
              id="orphan-tasks"
              type="checkbox"
              checked={showOrphans}
              onChange={(event) => onOrphansChange(event.target.checked)}
            />
          </label>
          {chatOrigin && <ChatOriginFilter {...chatOrigin} />}
          <label className="panel-label" htmlFor="instance-filter">
            Instances
          </label>
          <select
            className="filter-select"
            id="instance-filter"
            aria-label="Filter by Codex instance"
            value={instance}
            onChange={(event) => onInstanceChange(event.target.value)}
          >
            <option value="">All instances</option>
            {instances.map((value) => (
              <option key={value.id} value={value.id}>
                {value.name}
              </option>
            ))}
          </select>
          <details
            className="status-section"
            open={!hasTags}
            onToggle={(event) => {
              if (event.currentTarget.open && hasTags) {
                const body = event.currentTarget.closest('.filter-panel-body');
                if (body) body.scrollTop = body.scrollHeight;
              }
            }}
          >
            <summary className="panel-label">
              Status
              <span>
                {active ? selected.length + ' selected' : 'All statuses'}
              </span>
              <Icon name="chevron" />
            </summary>
            <div className="status-options">
              <label className="status-option all-option">
                <input
                  ref={all}
                  id="all-statuses"
                  type="checkbox"
                  checked={!active}
                  onChange={(event) =>
                    onChange(event.target.checked ? null : [])
                  }
                />
                <span>All statuses</span>
                <span className="option-count" id="all-status-count">
                  {entries.length}
                </span>
              </label>
              <div className="option-divider" />
              <fieldset id="status-options">
                <legend className="visually-hidden">Statuses to show</legend>
                {taskStatusFilters.map((status) => (
                  <label className="status-option" key={status.id}>
                    <input
                      type="checkbox"
                      value={status.id}
                      id={`status-${status.id}`}
                      checked={selected.includes(status.id)}
                      onChange={(event) =>
                        toggle(status.id, event.target.checked)
                      }
                    />
                    <span className={`status-mark ${status.id}`}>
                      <Icon name={status.icon} />
                    </span>
                    <span>{status.label}</span>
                    <span
                      className="option-count"
                      id={`status-count-${status.id}`}
                    >
                      {counts.get(status.id)}
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          </details>
        </div>
        <footer className="status-panel-footer">
          <button
            type="button"
            className="reset-statuses"
            id="reset-all-filters"
            onClick={() => {
              setQuery('');
              onReset();
            }}
          >
            Reset
          </button>
          <span id="status-result-count" role="status">
            {total(visibleCount)} shown
          </span>
          <Button variant="primary" id="done-status" onClick={() => close()}>
            Done
          </Button>
        </footer>
      </section>
    </div>
  );
}

export function StatusFilterChips({
  statuses,
  visibleCount,
  onChange,
  onReset,
}: SelectionProps & { visibleCount: number; onReset: () => void }) {
  const selected = selection(statuses);
  const active = selected.length !== ids.length;
  const root = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const { tags, tagIds, chooseTag, clearTags } = useTags();
  const allTags = [...tags, untagged];
  const activeTags = tagIds.flatMap(
    (id) => allTags.find((tag) => tag.id === id) ?? [],
  );
  const selectionKey = JSON.stringify([selected, tagIds]);
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const remaining = root.current?.querySelectorAll<HTMLButtonElement>(
      '.remove-tag,.status-chip',
    );
    if (root.current?.hidden) focusTrigger();
    else
      (
        remaining?.[Math.min(pendingFocus.current, remaining.length - 1)] ||
        root.current?.querySelector<HTMLButtonElement>('#reset-statuses')
      )?.focus();
    pendingFocus.current = null;
  }, [selectionKey]);
  return (
    <div
      ref={root}
      className="active-filters"
      id="active-status-filters"
      hidden={!active && !activeTags.length}
    >
      {activeTags.length > 0 && (
        <>
          <span className="filter-caption tag-caption">
            <Tag className="icon" aria-hidden="true" />
            Tags
          </span>
          {activeTags.length > 1 && <TagMatch />}
          {activeTags.map((tag, index) => (
            <button
              key={tag.id}
              type="button"
              className="remove-tag"
              data-color={tag.color}
              data-remove-tag={tag.id}
              aria-label={'Remove ' + tag.name + ' filter'}
              onClick={() => {
                pendingFocus.current = index;
                chooseTag(tag.id);
              }}
            >
              <Pill tag={tag} />
              <Icon name="close" />
            </button>
          ))}
        </>
      )}
      {active && (
        <>
          <span className="filter-caption">Status is</span>
          <div className="status-chips" id="status-chips">
            {selected.length ? (
              taskStatusFilters
                .filter((status) => selected.includes(status.id))
                .map((status, index) => (
                  <button
                    key={status.id}
                    type="button"
                    className="status-chip"
                    data-remove-status={status.id}
                    aria-label={`Remove ${status.label} filter`}
                    onClick={() => {
                      pendingFocus.current = activeTags.length + index;
                      onChange(
                        normalize(selected.filter((id) => id !== status.id)),
                      );
                    }}
                  >
                    {status.label}
                    <Icon name="close" />
                  </button>
                ))
            ) : (
              <span className="no-status-chip">No statuses selected</span>
            )}
          </div>
        </>
      )}
      <button
        type="button"
        className="reset-statuses"
        id="reset-statuses"
        onClick={() => {
          if (active) onReset();
          if (activeTags.length) clearTags();
          focusTrigger();
        }}
      >
        {active ? 'Reset' : 'Clear tags'}
      </button>
      <span className="filtered-total" id="status-filtered-total">
        {total(visibleCount)}
      </span>
    </div>
  );
}

export function StatusNoResults({
  statuses,
  onReset,
  onClearFilters,
  hidden = false,
}: {
  statuses: string[] | null;
  onReset: () => void;
  onClearFilters: () => void;
  hidden?: boolean;
}) {
  const { tagIds, match, clearTags } = useTags();
  const message = !selection(statuses).length
    ? 'Choose at least one status, or show all statuses.'
    : match === 'all' && tagIds.length > 1
      ? 'Try matching any of the selected tags.'
      : tagIds.length
        ? 'Try another tag or clear your other filters.'
        : 'Try another status or clear your other filters.';
  return (
    <section
      className="no-results"
      id="status-no-results"
      hidden={hidden}
      aria-labelledby="status-empty-title"
    >
      <span className="empty-icon">
        <Icon name="filter" />
      </span>
      <h2 id="status-empty-title">No tasks match these filters</h2>
      <p id="status-empty-description">{message}</p>
      <div>
        {tagIds.length > 0 && (
          <Button
            onClick={() => {
              clearTags();
              focusTrigger();
            }}
          >
            Clear tags
          </Button>
        )}
        {statuses !== null && (
          <Button
            id="empty-reset-statuses"
            onClick={() => {
              onReset();
              focusTrigger();
            }}
          >
            Show all statuses
          </Button>
        )}
        <Button
          variant="quiet"
          id="clear-task-filters"
          onClick={onClearFilters}
        >
          Clear all filters
        </Button>
      </div>
    </section>
  );
}
