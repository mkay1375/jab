import { useCallback, useRef, useState } from 'react';
import { post, request } from './api.ts';
import { getColumns, reposition, type ColumnChange } from './columns.ts';
import type { BoardColumn, BoardSnapshot, Task } from './types.ts';
import type { Notify } from './task-actions.ts';

export type ColumnDialogState =
  | { kind: 'add'; after?: string; task?: Task }
  | { kind: 'edit' | 'delete' | 'pick'; column: BoardColumn };
export function useColumns(
  board: BoardSnapshot,
  applyBoard: (board: BoardSnapshot) => void,
  notify: Notify,
  showBoard: () => void,
) {
  const columns = getColumns(board);
  const [dialog, setDialog] = useState<
    (ColumnDialogState & { initial: BoardColumn[] }) | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const open = useCallback(
    (state: ColumnDialogState) => {
      if (pending.current) return;
      setError('');
      setDialog({ ...state, initial: columns });
    },
    [columns],
  );
  async function save(
    change: ColumnChange,
    message: string,
    target?: string,
    undo = false,
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const snapshot = await request<
        BoardSnapshot & { movedTaskIds?: string[] }
      >('/api/columns', post(change));
      applyBoard(snapshot);
      setDialog(null);
      if (target) {
        showBoard();
        requestAnimationFrame(() => {
          const lane = document.getElementById('lane-' + target);
          lane?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
          lane
            ?.querySelector<HTMLButtonElement>('.column-drag-handle')
            ?.focus({ preventScroll: true });
        });
      }
      const removed = change.previousColumns.find(
        (c) => !change.columns.some((n) => n.id === c.id),
      );
      const added = change.columns.find(
        (c) => !change.previousColumns.some((n) => n.id === c.id),
      );
      const assignments = (change.assignments ?? []).map(
        ({ id, from, to }) => ({ id, from: to, to: from }),
      );
      if (removed && change.deleteTo) {
        for (const id of snapshot.movedTaskIds ?? [])
          assignments.push({ id, from: change.deleteTo, to: removed.id });
      }
      notify(
        message,
        undo
          ? undefined
          : () =>
              void save(
                {
                  previousColumns: change.columns,
                  columns: change.previousColumns,
                  assignments,
                  deleteTo: added ? 'open' : undefined,
                },
                'Change undone.',
                removed?.id ?? (added ? undefined : target),
                true,
              ),
      );
    } catch (e) {
      const text =
        e instanceof Error ? e.message : 'Could not save column changes.';
      if (dialog && !undo) setError(text);
      else notify(text);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function move(column: BoardColumn, index: number) {
    if (index < 0 || index >= columns.length || columns[index] === column)
      return;
    void save(
      { columns: reposition(columns, column, index), previousColumns: columns },
      `“${column.name}” moved to position ${index + 1} of ${columns.length}.`,
      column.id,
    );
  }
  return {
    open,
    move,
    dialog,
    save,
    busy,
    error,
    close: () => setDialog(null),
  };
}
export type ColumnControls = ReturnType<typeof useColumns>;
