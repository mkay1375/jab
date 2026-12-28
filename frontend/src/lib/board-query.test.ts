import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  boardQueryKey,
  createBoardSelector,
  createBoardTransport,
} from './board-query.ts';
import type { BoardSnapshot } from './types.ts';

function snapshot(title = 'Example task'): BoardSnapshot {
  return {
    serverNow: 1,
    historySince: 0,
    hasMore: false,
    loadedDays: 14,
    lastSync: null,
    refreshing: false,
    githubRefreshing: false,
    sources: {},
    columnLayout: null,
    instances: [],
    tasks: [{ id: 'example', instanceId: 'demo', title }],
    autoResolve: {
      enabled: true,
      resolvePulls: true,
      delaySeconds: 30,
      shortTaskSeconds: 120,
      maxUserMessages: 3,
    },
    pollSeconds: 60,
  };
}
class Source {
  static current: Source;
  onopen?: () => void;
  onerror?: () => void;
  listener?: (event: { data: string }) => void;
  closed = false;
  constructor() {
    Source.current = this;
  }
  addEventListener(_type: string, listener: (event: { data: string }) => void) {
    this.listener = listener;
  }
  close() {
    this.closed = true;
  }
  push(board: BoardSnapshot) {
    this.listener?.({ data: JSON.stringify(board) });
  }
}
const EventSource = Source as unknown as typeof globalThis.EventSource;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());

describe('board query transport', () => {
  it('keeps revision and sync time current without notifying the board about metadata alone', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const onSync = vi.fn();
    const transport = createBoardTransport({
      client,
      onSync,
      EventSource,
      fetchBoard: () => new Promise<BoardSnapshot>(() => {}),
    });
    const observer = new QueryObserver(client, {
      queryKey: boardQueryKey,
      enabled: false,
      select: createBoardSelector(),
      notifyOnChangeProps: ['data'],
    });
    const changed = vi.fn();
    const unsubscribe = observer.subscribe(changed);
    transport.start();
    const first = {
      ...snapshot(),
      revision: 1,
      serverNow: Date.now(),
      lastSync: new Date().toISOString(),
    };
    Source.current.push(first);
    Source.current.push(first);
    expect(client.getQueryState(boardQueryKey)?.dataUpdateCount).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    const next = {
      ...first,
      revision: 3,
      serverNow: Date.now(),
      lastSync: new Date().toISOString(),
    };
    Source.current.push(next);
    Source.current.push({ ...snapshot('Out of date'), revision: 2 });
    expect(client.getQueryData(boardQueryKey)).toEqual(next);
    expect(changed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(55000);
    expect(onSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onSync.mock.lastCall?.[0].text).toMatch(/^Synced at /);
    Source.current.push({
      ...next,
      serverNow: Date.now(),
      historyStatus: 'failed',
    });
    expect(changed).toHaveBeenCalledTimes(2);
    Source.current.push({
      ...next,
      serverNow: Date.now(),
      historyStatus: 'failed',
      tasks: snapshot('Renamed').tasks,
    });
    expect(changed).toHaveBeenCalledTimes(3);
    expect(observer.getCurrentResult().data?.serverNow).toBe(first.serverNow);
    unsubscribe();
    transport.close();
  });

  it('resynchronizes clock drift and publishes edits on unversioned snapshots', () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const transport = createBoardTransport({ client, EventSource });
    transport.start();
    const select = createBoardSelector();
    function push(title: string, drift = 0) {
      Source.current.push({
        ...snapshot(title),
        serverNow: Date.now() + drift,
      });
      return select(client.getQueryData<BoardSnapshot>(boardQueryKey)!);
    }
    const first = push('First');
    expect(push('First', 50)).toBe(first);
    expect(push('First', 3000)).not.toBe(first);
    expect(push('Second', 3000).tasks[0].title).toBe('Second');
    transport.close();
  });

  it('keeps a pushed snapshot when an older HTTP read finishes afterward', async () => {
    const client = new QueryClient();
    const pending = deferred<BoardSnapshot>();
    const transport = createBoardTransport({
      client,
      EventSource,
      fetchBoard: () => pending.promise,
    });
    transport.start();
    const loading = transport.load();
    Source.current.push(snapshot('Updated through SSE'));
    pending.resolve(snapshot('Stale HTTP response'));
    await loading;
    expect(
      client.getQueryData<BoardSnapshot>(boardQueryKey)?.tasks[0].title,
    ).toBe('Updated through SSE');
    transport.close();
  });
  it('invalidates an older read when a mutation supplies a fresh snapshot', async () => {
    const client = new QueryClient();
    const pending = deferred<BoardSnapshot>();
    const transport = createBoardTransport({
      client,
      EventSource: null,
      fetchBoard: () => pending.promise,
    });
    transport.start();
    const loading = transport.load();
    transport.applyBoard(snapshot('Saved title'));
    pending.resolve(snapshot('Old title'));
    await loading;
    expect(
      client.getQueryData<BoardSnapshot>(boardQueryKey)?.tasks[0].title,
    ).toBe('Saved title');
    transport.close();
  });
  it('does not let reconnect failures postpone fallback polling', async () => {
    vi.useFakeTimers();
    const fetchBoard = vi.fn(async () => snapshot());
    const transport = createBoardTransport({
      client: new QueryClient(),
      EventSource,
      fetchBoard,
    });
    transport.start();
    await transport.load();
    Source.current.onopen?.();
    Source.current.onerror?.();
    for (let index = 0; index < 3; index++) {
      await vi.advanceTimersByTimeAsync(1000);
      Source.current.onerror?.();
    }
    expect(fetchBoard).toHaveBeenCalledTimes(2);
    transport.close();
  });
  it('cleans up timers, connections, and late responses, and can restart after StrictMode cleanup', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const pending = deferred<BoardSnapshot>();
    const fetchBoard = vi.fn(() => pending.promise);
    const transport = createBoardTransport({ client, EventSource, fetchBoard });
    transport.start();
    const loading = transport.load();
    const first = Source.current;
    transport.close();
    pending.resolve(snapshot());
    await loading;
    await vi.advanceTimersByTimeAsync(30000);
    expect(first.closed).toBe(true);
    expect(client.getQueryData(boardQueryKey)).toBeUndefined();
    expect(fetchBoard).toHaveBeenCalledTimes(1);
    transport.start();
    await transport.load();
    expect(client.getQueryData(boardQueryKey)).toEqual(snapshot());
    transport.close();
  });
  it('ignores a queued event from a closed connection after a restart', () => {
    const client = new QueryClient();
    const transport = createBoardTransport({ client, EventSource });
    transport.start();
    const old = Source.current;
    transport.close();
    transport.start();
    Source.current.push(snapshot('Current connection'));
    old.push(snapshot('Closed connection'));
    expect(
      client.getQueryData<BoardSnapshot>(boardQueryKey)?.tasks[0].title,
    ).toBe('Current connection');
    transport.close();
  });
  it('keeps short background reads quiet and cancels delayed status after unmount', async () => {
    vi.useFakeTimers();
    const onSync = vi.fn();
    const transport = createBoardTransport({
      client: new QueryClient(),
      EventSource: null,
      onSync,
    });
    transport.start();
    transport.applyBoard({ ...snapshot(), refreshing: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onSync.mock.lastCall?.[0].busy).toBe(false);
    transport.close();
    const count = onSync.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(onSync).toHaveBeenCalledTimes(count);
  });
});

it('keeps the original sync delay through continuous snapshots and cancels it on errors', async () => {
  vi.useFakeTimers();
  const onSync = vi.fn();
  const transport = createBoardTransport({
    client: new QueryClient(),
    EventSource: null,
    onSync,
  });
  transport.start();
  transport.applyBoard({ ...snapshot(), refreshing: true });
  for (let index = 0; index < 2; index++) {
    await vi.advanceTimersByTimeAsync(500);
    transport.applyBoard({ ...snapshot(), refreshing: true });
  }
  await vi.advanceTimersByTimeAsync(499);
  expect(onSync.mock.lastCall?.[0].busy).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(onSync.mock.lastCall?.[0]).toEqual({ busy: true, text: 'Syncing…' });
  transport.applyBoard({ ...snapshot(), refreshing: false });
  expect(onSync.mock.lastCall?.[0].busy).toBe(false);
  transport.applyBoard({ ...snapshot(), refreshing: true });
  transport.applyBoard({
    ...snapshot(),
    refreshing: true,
    sources: { github: 'Unavailable' },
  });
  const count = onSync.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1500);
  expect(onSync).toHaveBeenCalledTimes(count);
  expect(onSync.mock.lastCall?.[0]).toEqual({
    busy: false,
    text: 'Sync issue',
  });
  transport.close();
});

it('makes manual refresh immediate and prevents a delayed status from replacing its error', async () => {
  vi.useFakeTimers();
  const onSync = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Offline');
    }),
  );
  const transport = createBoardTransport({
    client: new QueryClient(),
    EventSource: null,
    onSync,
  });
  transport.start();
  transport.applyBoard({ ...snapshot(), refreshing: true });
  await transport.refresh();
  expect(onSync.mock.calls.some((call) => call[0].busy)).toBe(true);
  expect(onSync.mock.lastCall?.[0]).toEqual({
    busy: false,
    text: 'Could not start sync',
  });
  const count = onSync.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1500);
  expect(onSync).toHaveBeenCalledTimes(count);
  transport.close();
  vi.unstubAllGlobals();
});

it('shows Synced now until exactly one minute and ages without another board event', async () => {
  vi.useFakeTimers();
  const now = Date.parse('2026-12-10T12:00:00Z');
  vi.setSystemTime(now);
  const onSync = vi.fn();
  const transport = createBoardTransport({
    client: new QueryClient(),
    EventSource,
    fetchBoard: () => new Promise<BoardSnapshot>(() => {}),
    onSync,
  });
  transport.start();
  transport.applyBoard({
    ...snapshot(),
    lastSync: new Date(now).toISOString(),
  });
  expect(onSync.mock.lastCall?.[0].text).toBe('Synced now');
  await vi.advanceTimersByTimeAsync(59999);
  expect(onSync.mock.lastCall?.[0].text).toBe('Synced now');
  await vi.advanceTimersByTimeAsync(1);
  expect(onSync.mock.lastCall?.[0].text).toMatch(/^Synced at /);
  transport.applyBoard({
    ...snapshot(),
    lastSync: new Date(Date.now() - 59999).toISOString(),
  });
  expect(onSync.mock.lastCall?.[0].text).toBe('Synced now');
  transport.applyBoard({
    ...snapshot(),
    lastSync: new Date(Date.now()).toISOString(),
    sources: { github: 'Unavailable' },
  });
  await vi.advanceTimersByTimeAsync(60000);
  expect(onSync.mock.lastCall?.[0].text).toBe('Sync issue');
  transport.applyBoard({
    ...snapshot(),
    lastSync: new Date(Date.now()).toISOString(),
  });
  const count = onSync.mock.calls.length;
  transport.close();
  await vi.advanceTimersByTimeAsync(60000);
  expect(onSync).toHaveBeenCalledTimes(count);
});
