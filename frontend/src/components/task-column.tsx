import { useContext, type RefObject } from 'react';
import {
  AddColumnContext,
  columnColor,
  getColumns,
  laneName,
} from '../lib/columns.ts';
import type { BoardColumn } from '../lib/types.ts';
import type { TaskSurfaceProps } from './task-card.tsx';
import { Icon } from './icon.tsx';
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverClose,
} from './ui/popover.tsx';

type Props = Pick<TaskSurfaceProps, 'entry' | 'board' | 'actions'>;

export function ColumnMarker({ column }: { column: BoardColumn }) {
  return (
    <span
      aria-hidden="true"
      className={'lane-symbol ' + column.id}
      style={
        column.color
          ? { background: columnColor(column.color), border: 0 }
          : undefined
      }
    >
      {column.id === 'resolved' && <Icon name="resolved" />}
    </span>
  );
}

export function TaskColumnSelect({ entry, board, actions }: Props) {
  return (
    <select
      className="task-column-select"
      aria-label={'Column for ' + entry.task.title}
      title={'Move task · ' + laneName(board, entry.lane)}
      disabled={actions.pending.has(entry.task.id)}
      value={entry.lane}
      onChange={(event) =>
        void actions.moveTask(entry.task, event.currentTarget.value)
      }
    >
      {getColumns(board).map((column) => (
        <option key={column.id} value={column.id}>
          {column.name}
        </option>
      ))}
    </select>
  );
}

export function TaskGrip({ entry, board, actions }: Props) {
  const { task } = entry;
  const pending = actions.pending.has(task.id);
  return (
    <Popover>
      <PopoverTrigger
        className="card-drag-handle"
        title="Drag or click to move"
        aria-label={'Move task: ' + task.title}
        aria-describedby="card-drag-help"
        data-task-focus-key={entry.kind + ':' + task.id}
        data-task-focus-role="drag"
        disabled={pending}
      >
        <svg className="grip-icon" viewBox="0 0 16 16" aria-hidden="true">
          {[3, 8, 13].map((cy) =>
            [5, 11].map((cx) => (
              <circle key={cx + ':' + cy} cx={cx} cy={cy} r="1.25" />
            )),
          )}
        </svg>
      </PopoverTrigger>
      <TaskMoveOptions
        entry={entry}
        board={board}
        actions={actions}
        focusRole="drag"
      />
    </Popover>
  );
}

type DetailContainer = RefObject<HTMLElement | null>;

export function TaskMoveButton({
  entry,
  board,
  actions,
  container,
}: Props & { container?: DetailContainer }) {
  const { task } = entry;
  const detail = Boolean(container);
  const props = {
    id: detail ? 'detail-later' : undefined,
    disabled: actions.pending.has(task.id),
    ...(!detail && {
      'data-later': task.id,
      'data-task-focus-key': entry.kind + ':' + task.id,
      'data-task-focus-role': 'later',
      'data-task-focus-action': 'later',
    }),
  };
  const className = detail ? 'btn quiet' : 'icon-btn';
  if (!getColumns(board).some((column) => column.color)) {
    const label = task.later ? 'Move to Open' : 'Move to On Hold';
    return (
      <button
        type="button"
        {...props}
        className={className}
        title={label}
        aria-label={detail ? label : label + ': ' + task.title}
        onClick={() => {
          const to = task.later ? 'open' : 'later';
          if (detail) void actions.moveTask(task, to);
          else void actions.moveTask(task, to, 'later');
        }}
      >
        <Icon name={task.later ? 'undo' : 'clock'} />
        {detail && label}
      </button>
    );
  }
  return (
    <Popover>
      <PopoverTrigger
        {...props}
        className={className + ' task-move-trigger'}
        title="Move to column"
        aria-label={'Move to column: ' + task.title}
      >
        <Icon name="move" />
        {detail && 'Move to'}
        <Icon name="chevron" />
      </PopoverTrigger>
      <TaskMoveOptions
        entry={entry}
        board={board}
        actions={actions}
        container={container}
        focusRole={detail ? undefined : 'later'}
      />
    </Popover>
  );
}

function TaskMoveOptions({
  entry,
  board,
  actions,
  container,
  focusRole,
}: Props & { container?: DetailContainer; focusRole?: 'drag' | 'later' }) {
  const { task } = entry;
  const add = useContext(AddColumnContext);
  const pending = actions.pending.has(task.id);
  return (
    <PopoverContent
      container={container}
      align="end"
      onKeyDown={(event) => {
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            'button:not(:disabled)',
          ),
        );
        if (!items.length) return;
        const index = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const last = items.length - 1;
        const next = {
          Home: 0,
          End: last,
          ArrowDown: (index + 1) % items.length,
          ArrowUp: index <= 0 ? last : index - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items[next].focus();
      }}
      className="task-column-menu"
      aria-label="Move to column"
      onClick={(event) => event.stopPropagation()}
    >
      <p>Move to column</p>
      {getColumns(board).map((column) => (
        <PopoverClose
          key={column.id}
          aria-current={entry.lane === column.id}
          disabled={pending || entry.lane === column.id}
          onClick={() => void actions.moveTask(task, column.id, focusRole)}
        >
          <ColumnMarker column={column} />
          <span>{column.name}</span>
          {entry.lane === column.id && <Icon name="check" />}
        </PopoverClose>
      ))}
      <hr />
      <PopoverClose disabled={pending} onClick={() => add(task)}>
        <Icon name="plus" />
        Add column
      </PopoverClose>
    </PopoverContent>
  );
}
