import { useContext } from 'react';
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
  const add = useContext(AddColumnContext);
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
      <PopoverContent
        align="end"
        className="task-column-menu"
        aria-label="Move to column"
        onClick={(event) => event.stopPropagation()}
      >
        <p>Move to</p>
        {getColumns(board).map((column) => (
          <PopoverClose
            key={column.id}
            aria-current={entry.lane === column.id}
            disabled={pending}
            onClick={() => void actions.moveTask(task, column.id, 'drag')}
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
    </Popover>
  );
}
