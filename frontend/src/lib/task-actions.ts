import { useCallback, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { boardEntries } from '../../../public/board-model.js';
import { laneName } from './columns.ts';
import { post, request } from './api.ts';
import type {
  BoardSnapshot,
  Lane,
  PendingTaskAction,
  Task,
  TaskEntry,
} from './types.ts';

export type Notify = (message: string, undo?: () => void) => void;
export type EditField = 'title' | 'note';
export interface TaskActions {
  pending: ReadonlyMap<string, PendingTaskAction>;
  moveErrors: ReadonlyMap<string, { lane: Lane }>;
  autoPending: ReadonlySet<string>;
  cancelPending: ReadonlySet<string>;
  terminalPending: ReadonlySet<string>;
  error: string;
  announcement: string;
  notify: Notify;
  moveTask: (task: Task, lane: Lane, focusRole?: string) => Promise<void>;
  markColumnDone: (tasks: Task[], restoring?: boolean) => Promise<void>;
  setAutoResolve: (
    task: Task,
    enabled: boolean | null,
    location?: string,
  ) => Promise<void>;
  cancelAutoResolve: (task: Task) => Promise<void>;
  editTask: (task: Task, field: EditField, value: string) => Promise<void>;
  openTerminal: (task: Task) => Promise<void>;
  linkPull: (task: Task, url: string | null) => Promise<void>;
}
function destinationRequest(task: Task, lane: Lane): [string, unknown] {
  const base = '/api/tasks/' + encodeURIComponent(task.id);
  if (lane === 'open' || lane === 'resolved')
    return [base + '/done', { done: lane === 'resolved' }];
  return [
    base + '/later',
    lane === 'later' ? { later: true } : { later: true, columnId: lane },
  ];
}
const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : 'The request could not be completed.';
function isSnapshot(value: unknown): value is BoardSnapshot {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'tasks' in value &&
    Array.isArray(value.tasks) &&
    'instances' in value &&
    Array.isArray(value.instances),
  );
}
function afterRender(action: () => void) {
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(action);
  else setTimeout(action, 0);
}

export function useTaskActions({
  board,
  applyBoard,
  load,
  notify,
}: {
  board: BoardSnapshot | undefined;
  applyBoard: (board: BoardSnapshot) => void;
  load: () => Promise<void>;
  notify: Notify;
}): TaskActions {
  const current = useRef({ board, applyBoard, load, notify });
  current.current = { board, applyBoard, load, notify };
  const pendingRef = useRef(new Map<string, PendingTaskAction>());
  const autoRef = useRef(new Set<string>());
  const cancelRef = useRef(new Set<string>());
  const terminalRef = useRef(new Set<string>());
  const [pending, setPending] = useState(new Map<string, PendingTaskAction>());
  const [moveErrors, setMoveErrors] = useState(
    new Map<string, { lane: Lane }>(),
  );
  const [autoPending, setAutoPending] = useState(new Set<string>());
  const [cancelPending, setCancelPending] = useState(new Set<string>());
  const [terminalPending, setTerminalPending] = useState(new Set<string>());
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const mutation = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) =>
      request<unknown>(path, post(body)),
  });
  const mutate = useRef(mutation.mutateAsync);
  mutate.current = mutation.mutateAsync;
  const save = useCallback(async (path: string, body: unknown) => {
    const data = await mutate.current({ path, body });
    if (isSnapshot(data)) current.current.applyBoard(data);
    return data;
  }, []);
  const begin = useCallback((task: Task, lane: Lane) => {
    pendingRef.current.set(task.id, { lane, startedAt: Date.now() });
    setPending(new Map(pendingRef.current));
    setMoveErrors((previous) => {
      const next = new Map(previous);
      next.delete(task.id);
      return next;
    });
    setAnnouncement(
      lane === 'resolved'
        ? 'Resolving ' + task.title + '. Card actions are temporarily disabled.'
        : 'Moving ' +
            task.title +
            ' to ' +
            laneName(current.current.board, lane) +
            '. Card actions are temporarily disabled.',
    );
  }, []);
  const finish = useCallback((task: Task) => {
    pendingRef.current.delete(task.id);
    setPending(new Map(pendingRef.current));
  }, []);
  const moveTask = useCallback(
    async (task: Task, lane: Lane, focusRole?: string, undoFrom?: Lane) => {
      if (pendingRef.current.has(task.id)) return;
      const { board } = current.current;
      if (!board) return;
      const entries = boardEntries(board) as TaskEntry[];
      let previous = entries.find((entry) => entry.task.id === task.id)?.lane;
      // History can omit an older chat immediately after resolution.
      if (
        !previous &&
        undoFrom === 'resolved' &&
        !board.tasks.some((item) => item.id === task.id)
      )
        previous = undoFrom;
      if (undoFrom && previous !== undoFrom) return;
      if (!previous || previous === lane) return;
      begin(task, lane);
      try {
        await save(...destinationRequest(task, lane));
        setError('');
        await current.current.load();
        current.current.notify(
          'Moved to ' + laneName(current.current.board, lane) + '.',
          () => {
            void moveTask(task, previous, focusRole, lane);
          },
        );
      } catch (failure) {
        setMoveErrors((errors) => new Map(errors).set(task.id, { lane }));
        setError(messageOf(failure));
        current.current.notify(messageOf(failure));
      } finally {
        const active = document.activeElement;
        const restore =
          focusRole &&
          (active === document.body ||
            (active instanceof Element &&
              active
                .closest('[data-highlight-key]')
                ?.getAttribute('data-highlight-key') ===
                'chat:' + task.id));
        finish(task);
        if (restore)
          afterRender(() => {
            const card = [
              ...document.querySelectorAll<HTMLElement>('.task-card'),
            ].find(
              (element) =>
                element.dataset.highlightKey === 'chat:' + task.id &&
                !element.closest('[inert]'),
            );
            const selector =
              focusRole === 'drag'
                ? '.card-drag-handle'
                : focusRole === 'later'
                  ? '[data-later]'
                  : '[data-done]';
            const control = card?.querySelector<HTMLElement>(selector);
            const destination = (
              boardEntries(current.current.board || {}) as TaskEntry[]
            ).find((entry) => entry.task.id === task.id)?.lane;
            (control?.getClientRects().length
              ? control
              : document.querySelector<HTMLElement>(
                  '#lane-' + destination + ' .column-toggle',
                )
            )?.focus({ preventScroll: true });
          });
      }
    },
    [begin, finish, save],
  );
  const markColumnDone = useCallback(
    async (tasks: Task[], restoring = false) => {
      if (
        !tasks.length ||
        tasks.some((task) => pendingRef.current.has(task.id))
      )
        return;
      const destination = (task: Task): Lane =>
        restoring
          ? (task.columnId ?? (task.later ? 'later' : 'open'))
          : 'resolved';
      tasks.forEach((task) => begin(task, destination(task)));
      const succeeded: Task[] = [];
      const failed: { task: Task; error: unknown }[] = [];
      try {
        for (const task of tasks) {
          try {
            await save(...destinationRequest(task, destination(task)));
            succeeded.push(task);
          } catch (failure) {
            failed.push({ task, error: failure });
          }
        }
        setMoveErrors((errors) => {
          const next = new Map(errors);
          failed.forEach(({ task }) =>
            next.set(task.id, { lane: destination(task) }),
          );
          return next;
        });
        setError(
          failed.length
            ? failed.length +
                ' tasks could not be ' +
                (restoring ? 'restored' : 'marked as done') +
                '. ' +
                messageOf(failed[0].error)
            : '',
        );
        const count = succeeded.length;
        current.current.notify(
          count +
            ' ' +
            (count === 1 ? 'task' : 'tasks') +
            ' ' +
            (restoring ? 'restored' : 'marked as done') +
            '.',
          !restoring && count
            ? () => {
                void markColumnDone(succeeded, true);
              }
            : undefined,
        );
        await current.current.load();
      } finally {
        tasks.forEach(finish);
        afterRender(() => {
          if (
            document.activeElement instanceof HTMLElement &&
            !document.activeElement.getClientRects().length
          ) {
            document
              .querySelector<HTMLElement>('#lane-open .column-toggle')
              ?.focus({ preventScroll: true });
          }
        });
      }
    },
    [begin, finish, save],
  );
  const setAutoResolve = useCallback(
    async (task: Task, enabled: boolean | null, location = 'card') => {
      if (autoRef.current.has(task.id) || pendingRef.current.has(task.id))
        return;
      autoRef.current.add(task.id);
      setAutoPending(new Set(autoRef.current));
      try {
        await save(
          '/api/tasks/' + encodeURIComponent(task.id) + '/auto-resolve',
          { enabled },
        );
      } catch (failure) {
        current.current.notify(messageOf(failure));
      } finally {
        autoRef.current.delete(task.id);
        setAutoPending(new Set(autoRef.current));
        afterRender(() =>
          document
            .querySelector<HTMLElement>(
              '[data-auto-task="' +
                CSS.escape(task.id) +
                '"][data-auto-location="' +
                location +
                '"]',
            )
            ?.focus({ preventScroll: true }),
        );
      }
    },
    [save],
  );
  const cancelAutoResolve = useCallback(
    async (task: Task) => {
      if (cancelRef.current.has(task.id) || pendingRef.current.has(task.id))
        return;
      cancelRef.current.add(task.id);
      setCancelPending(new Set(cancelRef.current));
      try {
        await save(
          '/api/tasks/' + encodeURIComponent(task.id) + '/cancel-auto-resolve',
          { turnId: task.autoResolve?.turnId },
        );
        await current.current.load();
        setError('');
        current.current.notify('Auto-resolve cancelled. Task kept in Open.');
      } catch (failure) {
        setError(messageOf(failure));
        await current.current.load();
      } finally {
        cancelRef.current.delete(task.id);
        setCancelPending(new Set(cancelRef.current));
        afterRender(() =>
          [...document.querySelectorAll<HTMLElement>('[data-done]')]
            .find(
              (element) =>
                element.dataset.done === task.id &&
                !element.closest('[inert]') &&
                element.getClientRects().length,
            )
            ?.focus({ preventScroll: true }),
        );
      }
    },
    [save],
  );
  const editTask = useCallback(
    async (task: Task, field: EditField, value: string) => {
      await save(
        '/api/tasks/' +
          encodeURIComponent(task.id) +
          '/' +
          (field === 'title' ? 'rename' : 'note'),
        { [field]: value },
      );
    },
    [save],
  );
  const openTerminal = useCallback(async (task: Task) => {
    if (
      terminalRef.current.has(task.id) ||
      pendingRef.current.has(task.id) ||
      !(task.cwd || task.projectFolder)
    )
      return;
    terminalRef.current.add(task.id);
    setTerminalPending(new Set(terminalRef.current));
    try {
      await request(
        '/api/tasks/' + encodeURIComponent(task.id) + '/open-terminal',
        post({}),
      );
      setError('');
    } catch (failure) {
      setError(messageOf(failure));
      current.current.notify(messageOf(failure));
    } finally {
      terminalRef.current.delete(task.id);
      setTerminalPending(new Set(terminalRef.current));
    }
  }, []);
  const linkPull = useCallback(
    async (task: Task, url: string | null) => {
      await save('/api/tasks/' + encodeURIComponent(task.id) + '/pull', {
        url,
      });
      await current.current.load();
      current.current.notify(
        url ? 'PR link saved.' : 'Automatic PR matching enabled.',
      );
    },
    [save],
  );
  return {
    pending,
    moveErrors,
    autoPending,
    cancelPending,
    terminalPending,
    error,
    announcement,
    notify,
    moveTask,
    markColumnDone,
    setAutoResolve,
    cancelAutoResolve,
    editTask,
    openTerminal,
    linkPull,
  };
}
