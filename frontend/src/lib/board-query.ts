import { desktop, subscribeBoard } from './desktop.ts';
import { useEffect, useMemo, useState } from 'react';
import {
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { post, request } from './api.ts';
import type { BoardSnapshot, SyncStatus } from './types.ts';

export const boardQueryKey = ['board'] as const;

interface TransportOptions {
  client: QueryClient;
  fetchBoard?: () => Promise<BoardSnapshot>;
  EventSource?: typeof globalThis.EventSource | null;
  onSync?: (status: SyncStatus) => void;
  onError?: (error: Error | null) => void;
}

export function createBoardTransport({
  client,
  fetchBoard = () => request<BoardSnapshot>('/api/board'),
  EventSource: Source = globalThis.EventSource,
  onSync = () => {},
  onError = () => {},
}: TransportOptions) {
  let subscription: ReturnType<typeof subscribeBoard> | undefined;
  let sequence = 0;
  let closed = true;
  let connected = false;
  let source: EventSource | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let ageTimer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let published: SyncStatus | undefined;
  let currentBoard = client.getQueryData<BoardSnapshot>(boardQueryKey);
  const times = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  function report(status: SyncStatus) {
    if (published?.busy === status.busy && published.text === status.text)
      return;
    published = status;
    onSync(status);
  }

  function publishSync() {
    clearTimeout(ageTimer);
    ageTimer = undefined;
    const syncedAt = currentBoard?.lastSync
      ? new Date(currentBoard.lastSync).getTime()
      : NaN;
    const remaining = syncedAt + 60000 - Date.now();
    if (!busy && remaining > 0) {
      ageTimer = setTimeout(publishSync, Math.min(remaining, 60000));
    }
    report({
      busy,
      text: busy
        ? 'Syncing…'
        : Number.isFinite(syncedAt)
          ? remaining > 0
            ? 'Synced now'
            : `Synced at ${times.format(syncedAt)}`
          : 'Waiting for first sync',
    });
  }
  function syncError(text: string) {
    clearTimeout(ageTimer);
    ageTimer = undefined;
    clearTimeout(syncTimer);
    syncTimer = undefined;
    busy = false;
    report({ busy, text });
  }
  function receive(board: BoardSnapshot) {
    if ((board.revision ?? 0) < (currentBoard?.revision ?? 0)) return;
    const next = replaceEqualDeep(currentBoard, board);
    if (currentBoard !== next)
      currentBoard = client.setQueryData<BoardSnapshot>(boardQueryKey, next);
    onError(null);
    if (Object.values(board.sources || {}).some(Boolean)) {
      syncError('Sync issue');
      return;
    }
    if (!board.refreshing) {
      clearTimeout(syncTimer);
      syncTimer = undefined;
      busy = false;
    } else if (!busy && syncTimer === undefined) {
      syncTimer = setTimeout(() => {
        syncTimer = undefined;
        if (closed) return;
        busy = true;
        publishSync();
      }, 1500);
    }
    publishSync();
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!closed)
      pollTimer = setTimeout(() => void load(), connected ? 30000 : 3000);
  }
  async function load() {
    if (closed) return;
    clearTimeout(pollTimer);
    const current = ++sequence;
    try {
      if (subscription) await subscription;
      if (closed || current !== sequence) return;
      const board = await fetchBoard();
      if (current === sequence && !closed) receive(board);
    } catch (error) {
      if (current === sequence && !closed) {
        onError(
          error instanceof Error ? error : new Error('Board disconnected'),
        );
        syncError('Board disconnected');
      }
    } finally {
      if (current === sequence) schedulePoll();
    }
  }
  function applyBoard(board: BoardSnapshot) {
    if (closed) return;
    ++sequence;
    receive(board);
    schedulePoll();
  }
  function start() {
    if (!closed) return;
    closed = false;
    ++sequence;
    if (desktop) {
      const active = subscribeBoard(() => {
        if (subscription === active) void load();
      })
        .then((stop) => {
          if (subscription === active) connected = true;
          return stop;
        })
        .catch(() => () => {});
      subscription = active;
    } else if (Source) {
      const activeSource = new Source('/api/events');
      source = activeSource;
      source.onopen = () => {
        if (closed || source !== activeSource) return;
        connected = true;
        schedulePoll();
      };
      source.onerror = () => {
        if (closed || source !== activeSource) return;
        const wasConnected = connected;
        connected = false;
        if (wasConnected) schedulePoll();
      };
      source.addEventListener('board', (event) => {
        if (closed || source !== activeSource) return;
        try {
          const board = JSON.parse(event.data) as BoardSnapshot;
          if (!Array.isArray(board.tasks) || !Array.isArray(board.instances))
            throw new Error('Invalid board snapshot');
          applyBoard(board);
        } catch {
          void load();
        }
      });
    }
    if (currentBoard) receive(currentBoard);
  }
  function close() {
    clearTimeout(ageTimer);
    ageTimer = undefined;
    closed = true;
    ++sequence;
    clearTimeout(pollTimer);
    clearTimeout(syncTimer);
    pollTimer = undefined;
    syncTimer = undefined;
    connected = false;
    busy = false;
    void subscription?.then((stop) => stop());
    subscription = undefined;
    source?.close();
    source = undefined;
  }
  async function refresh() {
    if (closed) return;
    clearTimeout(syncTimer);
    syncTimer = undefined;
    busy = true;
    publishSync();
    try {
      await request('/api/refresh', post());
      await load();
    } catch (error) {
      if (!closed) {
        onError(
          error instanceof Error ? error : new Error('Could not start sync'),
        );
        syncError('Could not start sync');
      }
    }
  }
  return { start, close, load, applyBoard, refresh };
}

// Keep the full revision and sync state in the cache. Only notify the board
// when rendered data changes or the server clock drifts by a visible second.
// React Query structurally shares unchanged arrays and objects before select.
const syncFields = new Set([
  'revision',
  'serverNow',
  'lastSync',
  'refreshing',
  'githubRefreshing',
]);
export function createBoardSelector() {
  let previous: BoardSnapshot | undefined;
  let clockOffset = 0;
  return (board: BoardSnapshot) => {
    const offset = board.serverNow - Date.now();
    const last = previous;
    if (last && Math.abs(offset - clockOffset) < 1000) {
      const keys = Object.keys(board) as (keyof BoardSnapshot)[];
      if (
        keys.length === Object.keys(last).length &&
        keys.every((key) => syncFields.has(key) || board[key] === last[key])
      )
        return last;
      // Preserve the timestamp used to derive the shared card clock offset.
      previous = { ...board, serverNow: last.serverNow };
    } else {
      clockOffset = offset;
      previous = board;
    }
    return previous;
  };
}

export function useBoard() {
  const client = useQueryClient();
  const [sync, setSync] = useState<SyncStatus>({
    text: 'Connecting…',
    busy: false,
  });
  const [error, setError] = useState<Error | null>(null);
  const select = useMemo(createBoardSelector, []);
  // The transport owns reads so automatic query refetches cannot race SSE snapshots.
  const query = useQuery<BoardSnapshot>({
    queryKey: boardQueryKey,
    queryFn: () => request<BoardSnapshot>('/api/board'),
    enabled: false,
    select,
    gcTime: Infinity,
  });
  const transport = useMemo(
    () => createBoardTransport({ client, onSync: setSync, onError: setError }),
    [client],
  );
  useEffect(() => {
    transport.start();
    void transport.load();
    const visible = () => {
      if (!document.hidden) void transport.load();
    };
    if (desktop) window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
      transport.close();
    };
  }, [transport]);
  return {
    board: query.data,
    sync,
    error,
    load: transport.load,
    refresh: transport.refresh,
    applyBoard: transport.applyBoard,
  };
}
