import { createContext } from 'react';
import { isDone } from '../../../public/board-model.js';
import type { BoardSnapshot, BoardColumn, Task } from './types.ts';
const defaults: BoardColumn[] = [
  { id: 'open', name: 'Open' },
  { id: 'later', name: 'On Hold' },
  { id: 'resolved', name: 'Resolved' },
];
export const getColumns = (board?: BoardSnapshot) => board?.columns ?? defaults;
export const laneName = (board: BoardSnapshot | undefined, id: string) =>
  getColumns(board).find((c) => c.id === id)?.name ?? 'column';
export const AddColumnContext = createContext<(task?: Task) => void>(() => {});
export const colors: Record<string, string> = {
  Amber: '#d98c21',
  Coral: '#d7654b',
  Rose: '#ca5086',
  Violet: '#9362cd',
  Indigo: '#5c63d8',
  Blue: '#397fc9',
  Teal: '#168c8a',
  Slate: '#76849b',
};
export const columnColor = (color?: string) =>
  colors[color ?? ''] ?? 'var(--accent)';

export function newColumnId() {
  // Desktop webviews may lack the secure-context-only randomUUID API.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return (
    'custom-' +
    Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  );
}

export type Assignment = { id: string; from: string; to: string };
export type ColumnChange = {
  columns: BoardColumn[];
  previousColumns: BoardColumn[];
  deleteTo?: string;
  assignments?: Assignment[];
};
export function assignTo(task: Task, to: string): Assignment {
  return {
    id: task.id,
    from: isDone(task)
      ? 'resolved'
      : (task.columnId ?? (task.later ? 'later' : 'open')),
    to,
  };
}
export function reposition(
  columns: BoardColumn[],
  column: BoardColumn,
  index: number,
) {
  const ordered = columns.filter((c) => c.id !== column.id);
  ordered.splice(index, 0, column);
  return ordered;
}
