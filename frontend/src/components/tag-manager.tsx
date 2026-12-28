import { useState, useLayoutEffect, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Tags,
  Tag,
  Trash2,
  GitMerge,
  ChevronRight,
  Check,
} from 'lucide-react';
import { Icon } from './icon.tsx';
import { Pill, palette } from './tag-pill.tsx';
import type {
  BoardColumn,
  BoardSnapshot,
  TaskTag,
  TaskEntry,
} from '../lib/types.ts';
import type { FormEvent, KeyboardEvent } from 'react';
import './tag-manager.css';
import { ColumnMarker } from './task-column.tsx';
import { getColumns } from '../lib/columns.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import { useTags } from '../lib/task-tags.ts';
import { projectLabel } from '../../../public/board-model.js';

const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
const key = (value: string) => clean(value).toLowerCase();
const countTasks = (n: number) => n + ' task' + (n === 1 ? '' : 's');

export function ManageButton({
  sidebar,
  beforeOpen,
}: {
  sidebar?: boolean;
  beforeOpen?: () => void;
}) {
  const { openManager } = useTags();
  return (
    <button
      type="button"
      aria-label="Manage tags"
      title="Manage tags"
      aria-haspopup="dialog"
      className={sidebar ? 'nav-item manage-nav' : 'manage-access'}
      onClick={() => {
        beforeOpen?.();
        openManager();
      }}
    >
      <Tags className="icon" aria-hidden />
      Manage tags
    </button>
  );
}

function SearchBox({
  value,
  setValue,
  placeholder,
  down,
  enter,
}: {
  value: string;
  setValue: (value: string) => void;
  placeholder: string;
  down?: () => void;
  enter?: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <label className="search tm-search">
      <Icon name="search" />
      <input
        ref={field}
        type="text"
        aria-label={placeholder}
        placeholder={placeholder + '…'}
        autoComplete="off"
        maxLength={100}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            setValue('');
          }
          if (event.key === 'ArrowDown' && down) {
            event.preventDefault();
            down();
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            enter?.();
          }
        }}
      />
      {value && (
        <button
          type="button"
          aria-label={'Clear ' + placeholder.toLowerCase()}
          className="icon-btn"
          onClick={() => {
            setValue('');
            field.current?.focus();
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </label>
  );
}

function Palette({
  value,
  setValue,
}: {
  value: string;
  setValue: (value: string) => void;
}) {
  return (
    <fieldset className="swatches">
      <legend>
        Color <span>{value}</span>
      </legend>
      {palette.map((shade) => (
        <label key={shade} title={shade} data-color={shade}>
          <input
            type="radio"
            name="tag-color"
            checked={value === shade}
            onChange={() => setValue(shade)}
            aria-label={shade}
          />
          <i className="color-dot">
            <Icon name="check" />
          </i>
        </label>
      ))}
    </fieldset>
  );
}

function TaskLine({
  entry,
  columns,
}: {
  entry: TaskEntry;
  columns: BoardColumn[];
}) {
  const column = columns.find((c) => c.id === entry.lane) ?? columns[0];
  return (
    <>
      <span title={column.name} className="tm-marker">
        <ColumnMarker column={column} />
        <span className="sr-only">{column.name}</span>
      </span>
      <span dir="auto" className="tm-task-title" title={entry.task.title}>
        {entry.task.title}
      </span>
      <span className="tm-project" title={projectLabel(entry.task)}>
        {projectLabel(entry.task)}
      </span>
    </>
  );
}

function Tasks({
  entries,
  board,
  ids,
  change,
  choosing,
  toggle,
  viewTag,
  dirty,
  creating,
  hiddenCount,
}: {
  entries: TaskEntry[];
  board: BoardSnapshot;
  ids: Set<string>;
  change: (id: string, assigned: boolean) => void;
  choosing: boolean;
  toggle: () => void;
  viewTag: () => void;
  dirty: boolean;
  creating: boolean;
  hiddenCount: number;
}) {
  const [query, setQuery] = useState('');
  const columns = getColumns(board);
  const assigned = entries.filter((e) => ids.has(e.task.id));
  const options = choosing
    ? entries.filter(({ task }) =>
        key(task.title + ' ' + projectLabel(task)).includes(key(query)),
      )
    : [];
  return (
    <section className="tm-tasks">
      <div className="tm-line">
        <h3>
          Tasks{' '}
          <span className="lane-count">
            {assigned.length}
            {choosing && ' / ' + entries.length}
          </span>
        </h3>
        {!creating && (
          <button
            type="button"
            className="tm-link"
            onClick={() => {
              toggle();
              setQuery('');
            }}
          >
            <Icon
              name={choosing ? 'check' : assigned.length ? 'rename' : 'plus'}
            />
            {choosing
              ? 'Done'
              : assigned.length
                ? 'Edit tasks'
                : 'Assign tasks'}
          </button>
        )}
        {creating && <span className="tm-muted">Optional</span>}
      </div>
      {hiddenCount > 0 && (
        <p className="tm-history">
          {countTasks(hiddenCount)} outside the loaded board. Only loaded tasks
          are listed here.
        </p>
      )}
      {choosing ? (
        <>
          <SearchBox
            placeholder="Find tasks"
            value={query}
            setValue={setQuery}
          />
          <div className="tm-picks" role="group" aria-label="Choose tasks">
            {options.map((entry) => (
              <label className="tm-task status-option" key={entry.task.id}>
                <input
                  type="checkbox"
                  checked={ids.has(entry.task.id)}
                  aria-label={entry.task.title}
                  onChange={(e) => change(entry.task.id, e.target.checked)}
                />
                <TaskLine entry={entry} columns={columns} />
              </label>
            ))}
            {!options.length && (
              <p className="tm-hint" role="status">
                No matching tasks
              </p>
            )}
          </div>
        </>
      ) : assigned.length ? (
        <>
          <ul className="tm-used">
            {assigned.map((entry) => (
              <li className="tm-task" key={entry.task.id}>
                <TaskLine entry={entry} columns={columns} />
              </li>
            ))}
          </ul>
          {!dirty && (
            <button
              type="button"
              className="tm-link tm-view"
              onClick={viewTag}
              title="Show these tasks across all projects, replacing current filters"
            >
              View on board <ArrowRight size={14} />
            </button>
          )}
        </>
      ) : (
        <p className="tm-hint">
          {hiddenCount
            ? 'No loaded tasks use this tag.'
            : 'No tasks use this tag yet.'}
        </p>
      )}
    </section>
  );
}

type Confirmation =
  | { kind: 'discard'; run: () => void }
  | { kind: 'delete' | 'merge'; tag: TaskTag };

function Confirm({
  confirmation,
  tags,
  uses,
  onAccept,
  onCancel,
}: {
  confirmation: Confirmation;
  tags: TaskTag[];
  uses: (id: string) => string[];
  onAccept: (target?: TaskTag) => void;
  onCancel: () => void;
}) {
  const props = useNativeDialog(true, onCancel);
  const { kind } = confirmation;
  const tag =
    confirmation.kind === 'discard'
      ? undefined
      : tags.find((t) => t.id === confirmation.tag.id);
  const count = (t: TaskTag) => t.taskCount ?? uses(t.id).length;
  const [to, setTo] = useState('');
  const [query, setQuery] = useState('');
  const target = tags.find((t) => t.id === to);
  const merging = kind === 'merge';
  const removing = kind === 'delete';
  const title = merging
    ? 'Merge tags'
    : removing
      ? 'Delete tag?'
      : 'Discard changes?';
  const from = tag ? count(tag) : 0;
  const options = tags.filter(
    (t) => t.id !== tag?.id && key(t.name).includes(key(query)),
  );
  const overlap =
    tag && target
      ? (tag.overlaps?.[to] ??
        (tag.overlaps
          ? 0
          : uses(tag.id).filter((id) => uses(to).includes(id)).length))
      : 0;
  const total = target ? from + count(target) - overlap : 0;
  useLayoutEffect(() => {
    props.ref.current
      ?.querySelector<HTMLElement>(merging ? 'input' : '.tm-no')
      ?.focus({ preventScroll: true });
  }, []);
  const stale =
    confirmation.kind !== 'discard' &&
    (!tag ||
      tag.name !== confirmation.tag.name ||
      tag.color !== confirmation.tag.color);
  return (
    <dialog
      {...props}
      className="tm-confirm"
      aria-labelledby="tm-confirm-title"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="dialog-head">
        <h2 id="tm-confirm-title">{title}</h2>
        <button
          className="icon-btn"
          aria-label="Close confirmation"
          onClick={onCancel}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="dialog-body">
        {stale ? (
          <p role="alert">
            This tag changed. Close this dialog and review the current tag.
          </p>
        ) : merging && tag ? (
          <>
            <div className="tm-transfer">
              <Pill tag={tag} />
              <ArrowRight aria-label="into" size={16} />
              {target ? <Pill tag={target} /> : <span>Choose a tag</span>}
            </div>
            <SearchBox
              value={query}
              setValue={setQuery}
              placeholder="Find destination tag"
            />
            <div className="tm-targets" role="group" aria-label="Merge into">
              {options.map((t) => (
                <button
                  key={t.id}
                  aria-pressed={t.id === to}
                  aria-label={'Merge into ' + t.name}
                  type="button"
                  onClick={() => setTo(t.id)}
                >
                  <Pill tag={t} />
                  <span>{countTasks(count(t))}</span>
                  <Check size={15} />
                </button>
              ))}
              {!options.length && <p className="tm-hint">No matching tags</p>}
            </div>
            <p role="status">
              {target ? (
                <>
                  After merging, <strong>{target.name}</strong> will be on{' '}
                  {countTasks(total)}.{' '}
                  {overlap > 0
                    ? countTasks(overlap) +
                      (overlap === 1 ? ' has' : ' have') +
                      ' both tags and will count once. '
                    : ''}
                  <strong>{tag.name}</strong> will be deleted.
                </>
              ) : (
                <>
                  Choose the tag to keep. It will replace{' '}
                  <strong>{tag.name}</strong> on every task, including older
                  history.
                </>
              )}
            </p>
          </>
        ) : removing && tag ? (
          <>
            <Pill tag={tag} />
            <p>
              {from
                ? 'This removes the tag from ' +
                  countTasks(from) +
                  ' across the board, including older history. Tasks and notes will stay on the board.'
                : 'No tasks use this tag. It will be removed from the board.'}
            </p>
          </>
        ) : (
          <p>
            You have unsaved changes to this tag. Discard them and continue?
          </p>
        )}
      </div>
      <footer className="dialog-footer">
        <button type="button" className="btn quiet tm-no" onClick={onCancel}>
          {kind === 'discard' ? 'Keep editing' : 'Cancel'}
        </button>
        <button
          type="button"
          className={'btn ' + (merging ? 'primary' : 'delete')}
          disabled={stale || (merging && !target)}
          onClick={() => onAccept(target)}
        >
          {merging ? 'Merge tags' : removing ? 'Delete tag' : 'Discard changes'}
        </button>
      </footer>
    </dialog>
  );
}

interface ManagerProps {
  open: boolean;
  close: () => void;
  board: BoardSnapshot;
  entries: TaskEntry[];
  viewTag: (id: string) => void;
  lastTag: string | undefined;
  remember: (id: string | undefined) => void;
}
interface Draft {
  original?: TaskTag;
  name: string;
  color: string;
  changes: Map<string, boolean>;
}

export function TagManager(props: ManagerProps) {
  return props.open ? <Manager {...props} /> : null;
}

function Manager({
  open,
  close,
  board,
  entries,
  viewTag,
  lastTag,
  remember,
}: ManagerProps) {
  const { tags, mutate } = useTags();
  const assignments = new Map<string, string[]>();
  for (const { task } of entries)
    for (const id of task.tagIds || []) {
      if (!assignments.has(id)) assignments.set(id, []);
      assignments.get(id)?.push(task.id);
    }
  const uses = (id: string) => assignments.get(id) || [];
  const count = (t: TaskTag) => t.taskCount ?? uses(t.id).length;
  const sorted = [...tags].sort(
    (a, b) => count(b) - count(a) || a.name.localeCompare(b.name),
  );
  const [selected, select] = useState<string | undefined>(
    lastTag || sorted[0]?.id,
  );
  const [query, search] = useState('');
  const [unused, showUnused] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [details, setDetails] = useState(false);
  const [confirmation, setConfirm] = useState<Confirmation | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);

  const unusedTags = sorted.filter((t) => !count(t));
  const found = (unused ? unusedTags : sorted).filter((t) =>
    key(t.name).includes(key(query)),
  );
  const creating = !!draft && !draft.original;
  const tag = draft
    ? tags.find((t) => t.id === draft.original?.id)
    : found.find((t) => t.id === selected) || found[0];
  const stale =
    draft?.original &&
    (!tag ||
      tag.name !== draft.original.name ||
      tag.color !== draft.original.color);
  const working: Draft | undefined =
    draft ||
    (tag && {
      original: tag,
      name: tag.name,
      color: tag.color,
      changes: new Map(),
    });
  const name = clean(working?.name || '');
  const reserved = key(name) === 'untagged';
  const duplicate = tags.some(
    (t) => t.id !== working?.original?.id && key(t.name) === key(name),
  );
  const invalid = stale
    ? 'This tag changed. Cancel to see the latest tags.'
    : reserved
      ? '“Untagged” is reserved for tasks without tags.'
      : duplicate
        ? 'This tag name is already in use.'
        : '';
  // Store explicit changes only. A sync may bring in other assignments during an edit.
  const used = new Set(tag ? uses(tag.id) : []);
  const taskIds = new Set(used);
  draft?.changes.forEach((assigned, id) => {
    if (assigned) taskIds.add(id);
    else taskIds.delete(id);
  });
  const dirty =
    !!draft &&
    (stale ||
      (draft.original?.name ?? '') !== name ||
      (draft.original?.color ?? 'Green') !== draft.color ||
      draft.changes.size > 0);
  const small = () => matchMedia('(max-width:660px)').matches;
  const guard = (run: () => void) => {
    if (dirty) setConfirm({ kind: 'discard', run });
    else run();
  };
  const reset = () => {
    setDraft(null);
    setError('');
    setChoosing(false);
    setNotice('');
  };
  function finish() {
    remember(tag?.id || selected);
    close();
    requestAnimationFrame(() => {
      if (
        !document.querySelector('dialog[open]') &&
        (!document.activeElement || document.activeElement === document.body)
      )
        document
          .querySelector<HTMLElement>(small() ? '#mobile-menu' : '.manage-nav')
          ?.focus({ preventScroll: true });
    });
  }
  function cancelEdit() {
    reset();
    if (creating) {
      setDetails(false);
      focusRow();
    } else
      requestAnimationFrame(() =>
        nameInput.current?.focus({ preventScroll: true }),
      );
  }
  function backToList() {
    guard(() => {
      reset();
      setDetails(false);
      focusRow();
    });
  }
  function escape() {
    if (confirmation || busy) return;
    if (creating || dirty) guard(cancelEdit);
    else if (choosing) setChoosing(false);
    else if (details && small()) backToList();
    else finish();
  }
  const dialog = useNativeDialog(open, escape);
  const focusRow = () =>
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>('[aria-pressed=true]')
        ?.focus({ preventScroll: true }),
    );
  useLayoutEffect(() => {
    if (!open) return;
    if (small())
      dialog.ref.current
        ?.querySelector<HTMLElement>('#manager-title')
        ?.focus({ preventScroll: true });
    if (!small())
      dialog.ref.current
        ?.querySelector<HTMLElement>('.tm-search input')
        ?.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (
      open &&
      !draft &&
      !details &&
      !found.some((t) => t.id === selected) &&
      found.length
    )
      select(found[0].id);

    if (open && details && !tag && !draft) setDetails(false);
  }, [open, selected, tags, details, query, unused]);
  useLayoutEffect(() => {
    if (!open) return;
    if (body.current) body.current.scrollTop = 0;
    list.current
      ?.querySelector<HTMLElement>('[aria-pressed=true]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, tag?.id, creating]);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(timeout);
  }, [notice]);
  function choose(t: TaskTag, keyboard = false) {
    if (tag?.id === t.id && !creating) {
      setDetails(true);
      if (keyboard) nameInput.current?.focus();
      return;
    }
    guard(() => {
      reset();
      select(t.id);
      setDetails(true);
      requestAnimationFrame(() => {
        if (keyboard && !small()) nameInput.current?.focus();
        if (small())
          dialog.ref.current?.querySelector<HTMLElement>('.tm-back')?.focus();
      });
    });
  }
  function add() {
    guard(() => {
      const initial = clean(query).length <= 32 ? clean(query) : '';
      const prefill =
        initial &&
        !tags.some((t) => key(t.name) === key(initial)) &&
        key(initial) !== 'untagged';
      reset();
      setDetails(true);
      setChoosing(true);
      setDraft({
        name: prefill ? initial : '',
        color: 'Green',
        changes: new Map(),
      });
      requestAnimationFrame(() => nameInput.current?.focus());
    });
  }
  function filterUnused(value: boolean) {
    if (unused === value) return;
    guard(() => {
      reset();
      showUnused(value);
      setDetails(false);
      search('');
    });
  }
  function edit(changes: Partial<Draft>) {
    if (!working) return;
    setError('');
    setNotice('');
    setDraft({ ...working, ...changes });
  }
  async function submit(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not save tags.',
      );
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (!dirty || invalid || !name || !draft) return;
    void submit(async () => {
      const snapshot = await mutate({
        action: 'save',
        id: draft.original?.id,
        name,
        color: draft.color,
        add: [...taskIds].filter((id) => !used.has(id)),
        remove: [...used].filter((id) => !taskIds.has(id)),
      });
      const id =
        draft.original?.id ??
        snapshot.tags?.find(
          (candidate) =>
            key(candidate.name) === key(name) &&
            !tags.some((previous) => candidate.id === previous.id),
        )?.id;
      reset();
      select(id);
      remember(id);
      if (!key(name).includes(key(query))) search('');
      if (unused && taskIds.size) showUnused(false);
      setDetails(true);
      setNotice(creating ? 'Tag created' : 'Changes saved');
      requestAnimationFrame(() =>
        list.current
          ?.querySelector('[aria-pressed=true]')
          ?.scrollIntoView?.({ block: 'nearest' }),
      );
    });
  }
  function act(target?: TaskTag) {
    if (!confirmation) return;
    setConfirm(null);
    if (confirmation.kind === 'discard') {
      confirmation.run();
      return;
    }
    const source = confirmation.tag;
    const index = found.findIndex((t) => t.id === source.id);
    const next = target || found[index + 1] || found[index - 1];
    if (confirmation.kind === 'merge' && !target) return;
    void submit(async () => {
      await mutate(
        target
          ? { action: 'merge', id: source.id, target: target.id }
          : { action: 'delete', id: source.id },
      );
      if (target) {
        search('');
        showUnused(false);
      }
      select(next?.id);
      remember(next?.id);
      reset();
      setDetails(Boolean(target));
      setNotice(target ? 'Tags merged' : 'Tag deleted');
      focusRow();
    });
  }
  function onListKey(e: KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button[data-tag]',
      ),
    ];
    const index = items.findIndex((item) => item === e.target);
    if (index < 0 || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key))
      return;
    e.preventDefault();
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : index + (e.key === 'ArrowDown' ? 1 : -1);
    items[next]?.focus();
  }
  const resultEmpty = !!clean(query)
    ? 'No matching tags'
    : unused
      ? 'No unused tags'
      : 'No tags yet';
  return (
    <dialog
      {...dialog}
      className="tag-manager"
      aria-labelledby="manager-title"
      data-details={details}
      aria-busy={busy}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="dialog-head" inert={busy}>
        <button
          className="icon-btn tm-back"
          aria-label="Back to tags"
          onClick={backToList}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="tm-heading">
          <h2 tabIndex={-1} id="manager-title">
            Manage tags
          </h2>
          <p className="subtle">Shared across all projects and instances.</p>
        </div>
        <button
          className="btn primary tm-new"
          onClick={add}
          disabled={creating}
        >
          <Icon name="plus" />
          New tag
        </button>
        <button
          className="icon-btn"
          aria-label="Close tag manager"
          onClick={() => guard(finish)}
        >
          <Icon name="close" />
        </button>
      </header>
      {error && (
        <p className="tm-message" role="alert">
          {error}
        </p>
      )}
      <div className="tm-layout" inert={busy}>
        <div className="tm-library">
          <SearchBox
            placeholder="Search tags"
            value={query}
            setValue={(value) => {
              search(value);
              if (!dirty && !creating) {
                reset();
                setDetails(false);
              }
            }}
            down={() =>
              list.current?.querySelector<HTMLElement>('[data-tag]')?.focus()
            }
            enter={() => (found.length ? choose(found[0], true) : add())}
          />
          <div className="view-tabs" role="group" aria-label="Filter tags">
            <button
              className="view-tab"
              aria-pressed={!unused}
              onClick={() => filterUnused(false)}
            >
              All tags <span>{tags.length}</span>
            </button>
            <button
              className="view-tab"
              aria-pressed={unused}
              onClick={() => filterUnused(true)}
            >
              Unused <span>{unusedTags.length}</span>
            </button>
          </div>
          <div
            ref={list}
            className="tm-list"
            role="group"
            aria-label="Board tags"
            onKeyDown={onListKey}
          >
            {found.map((t) => (
              <button
                key={t.id}
                data-tag={t.id}
                title={t.name + ' · ' + countTasks(count(t))}
                aria-label={t.name}
                aria-description={countTasks(count(t))}
                aria-pressed={t.id === tag?.id}
                onClick={(e) => choose(t, e.detail === 0)}
              >
                <Pill tag={t} />
                <span className="tm-usage">
                  {count(t)}
                  <span className="sr-only">
                    {count(t) === 1 ? ' task' : ' tasks'}
                  </span>
                </span>
                <ChevronRight size={14} aria-hidden />
              </button>
            ))}
            {!found.length && (
              <div className="tm-nothing" role="status">
                <p>{resultEmpty}</p>
                {clean(query) && (
                  <button className="tm-link" onClick={() => search('')}>
                    Clear search
                  </button>
                )}
                {!query && unused && (
                  <button
                    className="tm-link"
                    onClick={() => filterUnused(false)}
                  >
                    Show all tags
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        {working ? (
          <form className="tm-editor" onSubmit={save}>
            <div ref={body} className="tm-scroll">
              <div className="tm-line">
                <label htmlFor="managed-name">
                  {creating ? 'New tag name' : 'Tag name'}
                </label>
                <Pill
                  tag={{
                    id: 'preview',
                    name: name || 'Tag name',
                    color: working.color,
                  }}
                />
              </div>
              <div className="tm-field">
                <input
                  id="managed-name"
                  ref={nameInput}
                  value={working.name}
                  required
                  maxLength={32}
                  placeholder="Tag name"
                  autoComplete="off"
                  aria-invalid={!!invalid}
                  aria-describedby={invalid ? 'tm-error' : undefined}
                  onChange={(event) => edit({ name: event.target.value })}
                />
                <span>{working.name.length}/32</span>
              </div>
              {invalid && (
                <p id="tm-error" role="alert">
                  {invalid}
                </p>
              )}
              <Palette
                value={working.color}
                setValue={(color) => edit({ color })}
              />
              <Tasks
                key={working.original?.id || 'new'}
                entries={entries}
                board={board}
                ids={taskIds}
                hiddenCount={tag ? Math.max(0, count(tag) - used.size) : 0}
                change={(id, assigned) => {
                  const changes = new Map(working.changes);
                  if (assigned === used.has(id)) changes.delete(id);
                  else changes.set(id, assigned);
                  edit({ changes });
                }}
                choosing={choosing}
                toggle={() => {
                  setChoosing((v) => !v);
                }}
                viewTag={() => {
                  finish();
                  if (tag) viewTag(tag.id);
                }}
                dirty={dirty}
                creating={creating}
              />
            </div>
            <footer className="dialog-footer">
              {tag && !dirty ? (
                <>
                  <button
                    type="button"
                    className="btn quiet tm-red"
                    onClick={() => setConfirm({ kind: 'delete', tag })}
                  >
                    <Trash2 size={15} />
                    Delete
                  </button>
                  {tags.length > 1 && (
                    <button
                      type="button"
                      className="btn quiet"
                      onClick={() => setConfirm({ kind: 'merge', tag })}
                    >
                      <GitMerge size={15} />
                      Merge
                    </button>
                  )}
                  <span className="tm-space" />
                </>
              ) : (
                <>
                  <span className="tm-space" />
                  <button
                    type="button"
                    className="btn quiet"
                    onClick={cancelEdit}
                  >
                    Cancel
                  </button>
                </>
              )}
              <button
                className="btn primary"
                type="submit"
                disabled={!dirty || !name || !!invalid || busy}
              >
                {creating ? 'Create tag' : 'Save changes'}
              </button>
            </footer>
          </form>
        ) : (
          <div className="tm-blank">
            <Tag size={28} />
            <p>
              {!tags.length
                ? 'Create a tag to organize tasks across projects.'
                : unused
                  ? clean(query)
                    ? 'Try another name or search all tags.'
                    : 'Every tag is in use.'
                  : 'Try another name or create a tag.'}
            </p>
            {!unused && (
              <button className="btn" onClick={add}>
                <Icon name="plus" />
                {clean(query) &&
                key(query) !== 'untagged' &&
                clean(query).length <= 32
                  ? 'Create “' + clean(query) + '”'
                  : 'Create a tag'}
              </button>
            )}
          </div>
        )}
      </div>
      <div role="status" className="tm-saved" hidden={!notice}>
        <Check size={15} />
        {notice}
      </div>
      {confirmation && (
        <Confirm
          confirmation={confirmation}
          tags={sorted}
          uses={uses}
          onAccept={act}
          onCancel={() => setConfirm(null)}
        />
      )}
    </dialog>
  );
}
