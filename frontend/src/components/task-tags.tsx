import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Minus, Tag } from 'lucide-react';
import { useTags } from '../lib/task-tags.ts';
import type { TaskTag, Task, TagChange } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { useNativeDialog } from './task-shared.tsx';
import '../task-tags.css';

function Action({
  icon,
  label,
  onClick,
}: {
  icon: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="icon-btn"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}
function Close({ close }: { close: () => void }) {
  return <Action icon="close" label="Close" onClick={close} />;
}
const palette = [
  'Red',
  'Amber',
  'Green',
  'Teal',
  'Blue',
  'Violet',
  'Pink',
  'Gray',
];
export function Pill({ tag }: { tag: TaskTag }) {
  return (
    <span className="tag-pill" data-color={tag.color}>
      {tag.id === 'none' ? <Minus size={13} /> : <i className="color-dot" />}
      <span>{tag.name}</span>
    </span>
  );
}

type Save = (change: TagChange, finish: () => void) => void;
function TagForm({
  existing,
  initialName,
  task,
  back,
  finish,
  submit,
}: {
  existing?: TaskTag;
  initialName: string;
  task: Task;
  back: () => void;
  finish: () => void;
  submit: Save;
}) {
  const { tags } = useTags();
  const editing = Boolean(existing);
  const [name, setName] = useState(existing?.name ?? initialName);
  const [color, setColor] = useState(existing?.color || 'Green');
  const [confirm, setConfirm] = useState(false);
  const clean = name.trim().replace(/\s+/g, ' ');
  const duplicate =
    clean.toLowerCase() === 'untagged' ||
    tags.some(
      (tag) =>
        tag.id !== existing?.id &&
        tag.name.toLowerCase() === clean.toLowerCase(),
    );

  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [confirm]);
  function save(event: FormEvent) {
    event.preventDefault();
    if (!clean || duplicate) return;
    submit(
      existing
        ? { action: 'update', id: existing.id, name: clean, color }
        : { action: 'create', taskId: task.id, name: clean, color },
      finish,
    );
  }
  if (confirm && existing)
    return (
      <>
        <header className="status-panel-head">
          <h2>Delete tag?</h2>
          <Close close={() => setConfirm(false)} />
        </header>
        <div className="form-content">
          <Pill tag={existing} />
          <p>
            Remove this tag from all tasks on the board? The tasks will stay on
            the board.
          </p>
        </div>
        <footer className="status-panel-footer">
          <button
            autoFocus
            className="btn quiet"
            onClick={() => setConfirm(false)}
          >
            Cancel
          </button>
          <button
            className="btn delete"
            onClick={() => {
              submit({ action: 'delete', id: existing.id }, finish);
            }}
          >
            Delete tag
          </button>
        </footer>
      </>
    );
  return (
    <form className="tag-form" onSubmit={save}>
      <header className="status-panel-head">
        <h2>{editing ? 'Edit tag' : 'New tag'}</h2>
        <Close close={back} />
      </header>
      <div className="form-content">
        <label className="panel-label" htmlFor="tag-name">
          Name
        </label>
        <input
          id="tag-name"
          ref={input}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={32}
          placeholder="Tag name"
          required
        />
        {duplicate && (
          <p className="duplicate" role="alert">
            This tag name is already in use.
          </p>
        )}
        <fieldset className="swatches">
          <legend className="panel-label">Color</legend>
          {palette.map((shade) => (
            <label key={shade} title={shade} data-color={shade}>
              <input
                type="radio"
                name="color"
                checked={color === shade}
                onChange={() => setColor(shade)}
                aria-label={shade}
              />
              <i className="color-dot">
                <Icon name="check" />
              </i>
            </label>
          ))}
        </fieldset>
        <div className="preview">
          <Pill tag={{ id: 'preview', name: clean || 'Tag name', color }} />
        </div>
        {editing && <p>Changes apply to all tasks with this tag.</p>}
      </div>
      <footer className="status-panel-footer">
        {editing && (
          <button
            type="button"
            className="reset-statuses danger"
            onClick={() => setConfirm(true)}
          >
            Delete
          </button>
        )}
        <button type="button" className="btn quiet cancel" onClick={back}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={!clean || duplicate}
        >
          {editing ? 'Save' : 'Create & add'}
        </button>
      </footer>
    </form>
  );
}

interface TagProps {
  task: Task;
  disabled: boolean;
}
export function TagPicker({
  task,
  disabled,
  location = 'card',
}: TagProps & { location?: 'card' | 'list' | 'detail' }) {
  const { pin } = useTags();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = task.tagIds?.length ? 'Edit tags' : 'Add tag';
  useLayoutEffect(() => {
    if (!open) return;
    pin(task.id);
    return () => pin(null);
  }, [open, pin, task.id]);
  function close() {
    setOpen(false);
    requestAnimationFrame(() =>
      (trigger.current || document.getElementById('status-trigger'))?.focus({
        preventScroll: true,
      }),
    );
  }
  return (
    <>
      <button
        type="button"
        className={'tag-trigger ' + location}
        ref={trigger}
        title={label}
        aria-label={label + ' for ' + task.title}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          // Inline edits freeze card snapshots until the editor closes.
          const editor = document.querySelector<HTMLTextAreaElement>(
            '.task-inline-editor textarea',
          );
          if (editor) editor.focus();
          else setOpen(true);
        }}
      >
        <Tag className="icon" />
        {location === 'detail' ? (
          label
        ) : !task.tagIds?.length && location === 'card' ? (
          <span>Add tag</span>
        ) : null}
      </button>
      {open && <TagDialog task={task} trigger={trigger} close={close} />}
    </>
  );
}

// A native dialog keeps the editor above scrollable lanes and the modal task drawer.
function TagDialog({
  task,
  trigger,
  close,
}: {
  task: Task;
  trigger: RefObject<HTMLButtonElement | null>;
  close: () => void;
}) {
  const { tags, mutate } = useTags();
  const selected = task.tagIds ?? [];
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ existing?: TaskTag } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  useNativeDialog(dialog, true, close, () => !busy);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const anchor = trigger.current!;
    function place() {
      const width = innerWidth,
        height = window.visualViewport?.height || innerHeight;
      const card = anchor.closest('.task-card')?.getBoundingClientRect();
      const bounds = anchor.getBoundingClientRect();
      const w = node.offsetWidth,
        h = node.offsetHeight;
      let left = bounds.right - w,
        top = bounds.bottom + 8;
      if (width <= 600) {
        left = (width - w) / 2;
        top = height - h - 12;
      } else if (
        card &&
        (card.right + w + 24 <= width || card.left >= w + 24)
      ) {
        left =
          card.right + w + 24 <= width ? card.right + 10 : card.left - w - 10;
        top = card.top;
      } else if (top + h > height && bounds.top > h + 20)
        top = bounds.top - h - 8;
      node.style.left = Math.max(12, Math.min(left, width - w - 12)) + 'px';
      node.style.top = Math.max(12, Math.min(top, height - h - 12)) + 'px';
    }
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    place();
    if (innerWidth > 600) searchBox.current?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
      node.close();
    };
  }, [trigger]);
  const submit: Save = async (change, finish) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await mutate(change);
      finish();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not save tags.',
      );
    } finally {
      setBusy(false);
    }
  };
  const query = search.trim().replace(/\s+/g, ' ');
  const matches = tags.filter((tag) =>
    tag.name.toLowerCase().includes(query.toLowerCase()),
  );
  const exact = matches.find(
    (tag) => tag.name.toLowerCase() === query.toLowerCase(),
  );
  const create = query && !exact && query.toLowerCase() !== 'untagged';
  const back = () => {
    setForm(null);
    setError('');
    requestAnimationFrame(() =>
      searchBox.current?.focus({ preventScroll: true }),
    );
  };

  function select(id: string) {
    submit(
      {
        action: 'assign',
        taskId: task.id,
        id,
        assigned: !selected.includes(id),
      },
      () => {
        if (query) {
          setSearch('');
          searchBox.current?.focus({ preventScroll: true });
        }
      },
    );
  }
  return (
    <dialog
      ref={dialog}
      className="status-panel tag-picker"
      aria-label="Task tags"
      aria-busy={busy}
      onClickCapture={(event) => {
        if (busy) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {form ? (
        <TagForm
          submit={submit}
          existing={form.existing}
          initialName={query}
          task={task}
          back={back}
          finish={() => {
            setSearch('');
            back();
          }}
        />
      ) : (
        <>
          <header className="status-panel-head">
            <div className="picker-heading">
              <h2>Task tags</h2>
              <p>{task.title}</p>
            </div>
            <Close close={close} />
          </header>
          <label className="search picker-search">
            <Icon name="search" />
            <input
              ref={searchBox}
              type="text"
              aria-label="Find or create a tag"
              placeholder="Find or create a tag…"
              maxLength={32}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'ArrowDown')
                  event.currentTarget
                    .closest('.tag-picker')
                    ?.querySelector<HTMLElement>(
                      '.tag-choice input, .create-row',
                    )
                    ?.focus();
                if (event.key !== 'Enter' || !query) return;
                event.preventDefault();
                if (exact) select(exact.id);
                else if (create) setForm({});
              }}
            />
            {search && (
              <Action
                icon="close"
                label="Clear tag search"
                onClick={() => {
                  setSearch('');
                  searchBox.current?.focus();
                }}
              />
            )}
          </label>
          <div className="picker-body">
            {matches.map((tag) => (
              <div className="tag-choice" key={tag.id}>
                <label className="status-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(tag.id)}
                    aria-label={tag.name}
                    onChange={() => select(tag.id)}
                  />
                  <Pill tag={tag} />
                </label>
                <Action
                  icon="rename"
                  label={'Edit ' + tag.name + ' tag'}
                  onClick={() => setForm({ existing: tag })}
                />
              </div>
            ))}
            {!matches.length && !create && (
              <p className="no-match">
                {query
                  ? '“Untagged” is reserved for tasks with no tags.'
                  : 'Create your first tag.'}
              </p>
            )}
            {(!query || create) && (
              <button className="create-row" onClick={() => setForm({})}>
                <Icon name="plus" />
                <span>{query ? 'Create “' + query + '”' : 'New tag'}</span>
              </button>
            )}
          </div>
          <footer className="status-panel-footer">
            <span role="status">{selected.length} selected</span>
            <button className="btn primary" disabled={busy} onClick={close}>
              Done
            </button>
          </footer>
        </>
      )}
    </dialog>
  );
}
export function CardTags({
  task,
  disabled,
  onFilter,
}: TagProps & { onFilter?: () => void }) {
  const { tags, tagIds, chooseTag } = useTags();
  const assigned = (task.tagIds ?? [])
    .map((id) => tags.find((tag) => tag.id === id))
    .filter((tag): tag is TaskTag => !!tag);
  if (!assigned.length) return null;
  const limit = onFilter ? assigned.length : 3;
  if (assigned.length > limit)
    assigned.sort(
      (a, b) => Number(tagIds.includes(b.id)) - Number(tagIds.includes(a.id)),
    );
  const hidden = assigned.slice(limit).map((tag) => tag.name);
  return (
    <div className="card-tags">
      {assigned.slice(0, limit).map((tag) => {
        const active = tagIds.includes(tag.id);
        const label = active
          ? 'Remove ' + tag.name + ' filter'
          : 'Filter by ' + tag.name;
        return (
          <button
            type="button"
            key={tag.id}
            disabled={disabled}
            className="tag-link"
            aria-label={label}
            title={label}
            aria-pressed={active}
            onClick={() => {
              onFilter?.();
              chooseTag(tag.id);
              requestAnimationFrame(() => {
                document
                  .querySelector('.board-controls')
                  ?.scrollIntoView?.({ block: 'nearest' });
                (
                  document.querySelector<HTMLElement>(
                    '.active-filters .remove-tag',
                  ) ?? document.getElementById('status-trigger')
                )?.focus({ preventScroll: true });
              });
            }}
          >
            <Pill tag={tag} />
          </button>
        );
      })}
      {!!hidden.length && (
        <button
          type="button"
          className="more-tags"
          aria-label={'Show all tags for ' + task.title}
          disabled={disabled}
          title={hidden.join(', ')}
          onClick={(event) =>
            event.currentTarget
              .closest('.task-card,.list-task-row')
              ?.querySelector<HTMLButtonElement>('.tag-trigger')
              ?.click()
          }
        >
          +{hidden.length}
        </button>
      )}
    </div>
  );
}
