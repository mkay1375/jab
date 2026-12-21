import { useState } from 'react';
import { ArrowLeft, ArrowRight, Inbox, ListChecks, Trash2 } from 'lucide-react';
import { projectLabel } from '../../../public/board-model.js';
import { colors, assignTo, reposition } from '../lib/columns.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type { BoardColumn, TaskEntry } from '../lib/types.ts';
import type { ColumnControls } from '../lib/use-columns.ts';
import { Popover, PopoverTrigger, PopoverContent } from './ui/popover.tsx';
import { Icon } from './icon.tsx';
import './columns.css';

export function ColumnOptions({
  column,
  index,
  count,
  controls,
}: {
  column: BoardColumn;
  index: number;
  count: number;
  controls: ColumnControls;
}) {
  const [open, setOpen] = useState(false);
  const label = column.name + ' column options';
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="icon-btn column-menu"
        aria-label={label}
        title={label}
      >
        <Icon name="more" />
      </PopoverTrigger>
      <PopoverContent align="end" className="column-actions">
        <div onClick={() => setOpen(false)}>
          <button onClick={() => controls.open({ kind: 'edit', column })}>
            <Icon name="rename" />
            Edit column
          </button>
          <button onClick={() => controls.open({ kind: 'pick', column })}>
            <ListChecks />
            Move tasks here
          </button>
          <hr />
          <button
            disabled={!index}
            onClick={() => controls.move(column, index - 1)}
          >
            <ArrowLeft />
            Move left
          </button>
          <button
            disabled={index === count - 1}
            onClick={() => controls.move(column, index + 1)}
          >
            <ArrowRight />
            Move right
          </button>
          <button
            onClick={() => controls.open({ kind: 'add', after: column.id })}
          >
            <Icon name="plus" />
            Add column to the right
          </button>
          <hr />
          <button
            className="delete"
            onClick={() => controls.open({ kind: 'delete', column })}
          >
            <Trash2 />
            Delete column
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function EmptyColumn({
  column,
  controls,
}: {
  column: BoardColumn;
  controls: ColumnControls;
}) {
  return (
    <li className="empty empty-custom">
      <Inbox style={{ color: colors[column.color!] }} />
      <span>Drag a task here or select tasks from other columns.</span>
      <button
        className="btn"
        onClick={() => controls.open({ kind: 'pick', column })}
      >
        <ListChecks size={15} />
        Move tasks here
      </button>
    </li>
  );
}

export function ColumnDialog({
  controls,
  visible,
}: {
  controls: ColumnControls;
  visible: TaskEntry[];
}) {
  const { dialog, busy, error, save, close } = controls;
  const native = useNativeDialog(!!dialog, close, !busy);
  return (
    <dialog
      {...native}
      className="column-dialog"
      aria-labelledby="column-dialog-title"
    >
      {dialog && (
        <ColumnForm
          dialog={dialog}
          visible={visible}
          busy={busy}
          error={error}
          save={save}
          close={close}
        />
      )}
    </dialog>
  );
}

function ColumnForm({
  dialog,
  visible,
  busy,
  error,
  save,
  close,
}: Pick<ColumnControls, 'busy' | 'save' | 'close' | 'error'> & {
  dialog: NonNullable<ColumnControls['dialog']>;
  visible: TaskEntry[];
}) {
  const { kind, initial } = dialog;
  const current = kind === 'add' ? undefined : dialog.column;
  const order = initial.filter((c) => c !== current);
  const previous = current
    ? initial[initial.indexOf(current) - 1]?.id
    : initial[initial.findIndex((c) => c.id === 'resolved') - 1]?.id;
  const [name, setName] = useState(current?.name ?? '');
  const [color, setColor] = useState(
    current?.color ??
      [
        'Teal',
        'Amber',
        'Rose',
        'Blue',
        'Coral',
        'Indigo',
        'Violet',
        'Slate',
      ].find((k) => !initial.some((c) => c.color === k)) ??
      'Amber',
  );
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const normalize = (text: string) =>
    text.trim().replace(/\s+/g, ' ').toLowerCase();
  const duplicate = order.some((c) => normalize(c.name) === normalize(name));
  const choices = visible.filter(
    (e) => e.lane !== current?.id && e.lane !== 'resolved',
  );
  const picked = choices.filter((e) => selected.includes(e.task.id));
  const title =
    kind === 'pick'
      ? 'Move tasks to ' + current?.name
      : kind === 'delete'
        ? 'Delete column?'
        : kind === 'edit'
          ? 'Edit column'
          : 'Add column';
  const label =
    kind === 'pick'
      ? picked.length
        ? `Move ${picked.length} task${picked.length === 1 ? '' : 's'}`
        : 'Move tasks'
      : kind === 'delete'
        ? 'Delete column'
        : kind === 'edit'
          ? 'Save changes'
          : 'Add column';
  const editing = kind === 'add' || kind === 'edit';
  const disabled = editing
    ? !name.trim() || duplicate
    : kind === 'pick' && !picked.length;
  function submit(data: FormData) {
    if (disabled || busy) return;
    const previousColumns = initial;
    if (dialog.kind === 'delete') {
      const deleteTo = String(data.get('to'));
      return save(
        { columns: order, previousColumns, deleteTo },
        `“${dialog.column.name}” deleted.`,
        deleteTo,
      );
    }
    if (dialog.kind === 'pick') {
      const column = dialog.column;
      return save(
        {
          columns: initial,
          previousColumns,
          assignments: picked.map((e) => ({
            id: e.task.id,
            from: e.lane,
            to: column.id,
          })),
        },
        'Moved to ' + column.name + '.',
        column.id,
      );
    }
    const id = current?.id ?? 'custom-' + crypto.randomUUID();
    const index = order.findIndex((c) => c.id === data.get('after')) + 1;
    const columns = reposition(
      initial,
      { id, name: name.trim(), color },
      index,
    );
    const assignments =
      dialog.kind === 'add' && dialog.task
        ? [assignTo(dialog.task, id)]
        : undefined;
    return save(
      { columns, previousColumns, assignments },
      `“${name.trim()}” ${current ? 'updated' : 'added'}.`,
      id,
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <header className="dialog-head">
        <h2 id="column-dialog-title">{title}</h2>
        <button
          disabled={busy}
          className="icon-btn"
          type="button"
          aria-label="Close"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      <fieldset className="dialog-body" disabled={busy}>
        {editing && (
          <>
            <label className="form-field">
              Column name
              <input
                autoFocus
                required
                maxLength={40}
                placeholder="e.g. Ready for QA"
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={duplicate}
              />
              {duplicate && (
                <span role="alert">
                  A column with this name already exists.
                </span>
              )}
            </label>
            <fieldset className="column-palette">
              <legend>
                Color <span>{color}</span>
              </legend>
              <div>
                {Object.entries(colors).map(([key, value]) => (
                  <label key={key} title={key}>
                    <input
                      type="radio"
                      name="color"
                      aria-label={key}
                      checked={color === key}
                      onChange={() => setColor(key)}
                      style={{ background: value, color: value }}
                    />
                    <Icon name="check" />
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="form-field">
              Position
              <select
                name="after"
                defaultValue={
                  (dialog.kind === 'add' ? dialog.after : undefined) ??
                  previous ??
                  ''
                }
              >
                <option value="">First column</option>
                {order.map((c) => (
                  <option key={c.id} value={c.id}>
                    After {c.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="form-hint">
              <Icon name="info" />
              <span>
                {dialog.kind === 'add' && dialog.task
                  ? `“${dialog.task.title}” will move to this column.`
                  : 'Tasks stay in this column until you move or resolve them.'}
              </span>
            </div>
          </>
        )}
        {kind === 'delete' && (
          <>
            <p>
              Choose where to move all tasks from{' '}
              <strong>{current?.name}</strong>, including hidden tasks. Your
              tasks and notes will be kept.
            </p>
            <label className="form-field">
              Move tasks to
              <select name="to" defaultValue="open">
                {order
                  .filter((c) => c.id !== 'resolved')
                  .map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        {kind === 'pick' && (
          <>
            <p>Choose from active tasks that match your board filters.</p>
            <input
              type="search"
              autoFocus
              aria-label="Find a task"
              placeholder="Find a task…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="column-picks">
              {choices
                .filter(({ task }) =>
                  normalize(task.title + ' ' + projectLabel(task)).includes(
                    normalize(query),
                  ),
                )
                .map(({ task, lane }) => (
                  <label className="status-option" key={task.id}>
                    <input
                      type="checkbox"
                      checked={selected.includes(task.id)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, task.id]
                            : selected.filter((id) => id !== task.id),
                        )
                      }
                    />
                    <span>
                      {task.title}
                      <small>
                        {projectLabel(task)} ·{' '}
                        {initial.find((c) => c.id === lane)?.name}
                      </small>
                    </span>
                  </label>
                ))}
            </div>
          </>
        )}
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
      </fieldset>
      <footer className="dialog-footer">
        <button type="button" className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          type="submit"
          className={kind === 'delete' ? 'btn delete' : 'btn primary'}
          disabled={busy || disabled}
        >
          {label}
        </button>
      </footer>
    </form>
  );
}
