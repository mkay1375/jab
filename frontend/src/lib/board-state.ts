import { measureLayout } from './layout-motion.ts';
import { preferenceStorage } from '../../../public/preferences.js';
import {
  useLayoutEffect,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { taskStatusFilters } from '../../../public/board-model.js';
import { post, request } from './api.ts';
import type { ColumnLayout } from './types.ts';

export const boardLanes = ['open', 'later', 'resolved'];
export type BoardLane = (typeof boardLanes)[number];
export type Notify = (message: string) => void;
type WidthMode = 'full' | 'limited';
type StorageAccess = () => Pick<Storage, 'getItem' | 'setItem'>;
interface LayoutState {
  collapsed: ReadonlySet<string>;
  widthMode: WidthMode;
}
interface LayoutOptions {
  storage?: StorageAccess;
  persist?: (columns: string[], widthMode: WidthMode) => Promise<ColumnLayout>;
  notify?: Notify;
}
const collapseKey = 'jab-collapsed-columns';
const projectKey = 'jab-collapsed-projects';
const statusKey = 'jab-status-filter';
const validLane = (lane: string): lane is BoardLane =>
  lane === 'todo' ||
  boardLanes.includes(lane) ||
  /^custom-[a-zA-Z0-9-]+$/.test(lane);

export function createColumnLayoutController({
  storage = () => preferenceStorage,
  persist,
  notify = () => {},
}: LayoutOptions = {}) {
  let collapsed = new Set<string>(['later', 'resolved']);
  let widthMode: WidthMode = 'full';
  try {
    const saved: unknown = JSON.parse(storage().getItem(collapseKey) || 'null');
    if (Array.isArray(saved))
      collapsed = new Set(
        saved.filter(
          (id): id is string => typeof id === 'string' && validLane(id),
        ),
      );
  } catch {
    /* Browser storage is optional. */
  }
  let state: LayoutState = { collapsed, widthMode };
  let revision = 0;
  let remote: ColumnLayout | undefined;
  let received = false;
  let pending = 0;
  let failed = false;
  let saves: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();
  const update = () => {
    state = { collapsed, widthMode };
    listeners.forEach((listener) => listener());
  };
  const cache = () => {
    try {
      storage().setItem(collapseKey, JSON.stringify([...collapsed]));
    } catch {
      /* Keep layout usable without storage. */
    }
  };
  function receive(value: ColumnLayout | null | undefined) {
    if (value === undefined) return;
    const first = !received;
    received = true;
    if (value === null) {
      if (first && !pending) save();
    } else if (value.revision > revision) {
      if (pending) {
        if (!remote || value.revision > remote.revision) remote = value;
      } else {
        revision = value.revision;
        widthMode = value.widthMode === 'limited' ? 'limited' : 'full';
        collapsed = new Set(value.collapsedColumns.filter(validLane));
        cache();
        failed = false;
      }
    }
    update();
  }
  function save() {
    cache();
    if (!persist) return;
    const columns = [...collapsed];
    const width = widthMode;
    pending++;
    failed = false;
    saves = saves.then(async () => {
      try {
        const saved = await persist(columns, width);
        revision = Math.max(revision, saved.revision);
        failed = false;
      } catch {
        failed = true;
        notify('Could not save column layout. Change the layout to retry.');
      } finally {
        pending--;
        if (!pending && !failed && remote) {
          const latest = remote;
          remote = undefined;
          receive(latest);
        }
        update();
      }
    });
  }
  function setCollapsed(next: Set<string>) {
    collapsed = next;
    save();
    update();
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    receive,
    toggle(lane: string) {
      if (!validLane(lane)) return;
      const next = new Set(collapsed);
      if (!next.delete(lane)) next.add(lane);
      setCollapsed(next);
    },
    focusOpen(lanes: string[] = boardLanes) {
      setCollapsed(new Set(lanes.filter((id) => id !== 'open')));
    },
    expandAll() {
      setCollapsed(new Set());
    },
    toggleWidth() {
      widthMode = widthMode === 'full' ? 'limited' : 'full';
      save();
      update();
    },
    whenSaved: () => saves,
  };
}

export function useColumnLayout(
  value: ColumnLayout | null | undefined,
  notify: Notify,
  root: RefObject<HTMLElement | null>,
) {
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const [controller] = useState(() =>
    createColumnLayoutController({
      notify: (message) => notifyRef.current(message),
      persist: (collapsedColumns, widthMode) =>
        request<{ columnLayout: ColumnLayout }>(
          '/api/column-layout',
          post({ collapsedColumns, widthMode }),
        ).then((data) => data.columnLayout),
    }),
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => controller.receive(value), [controller, value]);
  const pending = useRef<(() => void) | undefined>(undefined);
  function prepare() {
    const board = root.current;
    if (board && !board.hidden)
      pending.current = measureLayout(
        board.querySelectorAll<HTMLElement>(':scope > .lane'),
      );
  }
  useLayoutEffect(() => {
    pending.current?.();
    pending.current = undefined;
  }, [state]);
  return {
    ...state,
    toggle(lane: string) {
      prepare();
      controller.toggle(lane);
    },
    focusOpen(lanes: string[]) {
      prepare();
      controller.focusOpen(lanes);
    },
    expandAll() {
      prepare();
      controller.expandAll();
    },
    toggleWidth() {
      prepare();
      controller.toggleWidth();
    },
    whenSaved: controller.whenSaved,
  };
}

function savedSet(key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(preferenceStorage.getItem(key) || 'null');
    if (Array.isArray(value))
      return new Set(
        value.filter((item): item is string => typeof item === 'string'),
      );
  } catch {
    /* Browser storage is optional. */
  }
  return new Set();
}
export function useProjectCollapse() {
  const [collapsed, setCollapsed] = useState(() => savedSet(projectKey));
  const toggle = useCallback((lane: string, project: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      const key = JSON.stringify([lane, project]);
      if (!next.delete(key)) next.add(key);
      try {
        preferenceStorage.setItem(projectKey, JSON.stringify([...next]));
      } catch {
        /* Keep toggles usable without storage. */
      }
      return next;
    });
  }, []);
  return {
    isCollapsed: (lane: string, project: string) =>
      collapsed.has(JSON.stringify([lane, project])),
    toggle,
  };
}

const statusIds = taskStatusFilters.map((status) => status.id);
export function normalizeStatuses(
  value: readonly string[] | null,
): string[] | null {
  if (value === null) return null;
  const selected = statusIds.filter((id) => value.includes(id));
  return selected.length === statusIds.length ? null : selected;
}
// Older saves classified merged PRs under completed or resolved. Versioned
// selections distinguish those saves from a deliberate exclusion of Merged.
export function readStatusSelection(saved: unknown): string[] | null {
  const legacy = Array.isArray(saved);
  const value = legacy
    ? saved
    : saved &&
        typeof saved === 'object' &&
        'version' in saved &&
        saved.version === 2 &&
        'statuses' in saved
      ? saved.statuses
      : null;
  if (
    !Array.isArray(value) ||
    !value.every((id) => typeof id === 'string' && statusIds.includes(id))
  )
    return null;
  const statuses =
    legacy && (value.includes('resolved') || value.includes('completed'))
      ? [...value, 'merged']
      : value;
  return normalizeStatuses(statuses);
}
export function useStatusFilterState() {
  const [statuses, update] = useState<string[] | null>(() => {
    try {
      return readStatusSelection(
        JSON.parse(preferenceStorage.getItem(statusKey) || 'null'),
      );
    } catch {
      return null;
    }
  });
  const setStatuses = useCallback((value: readonly string[] | null) => {
    const next = normalizeStatuses(value);
    update(next);
    try {
      preferenceStorage.setItem(
        statusKey,
        JSON.stringify({ version: 2, statuses: next }),
      );
    } catch {
      /* Keep filters usable without storage. */
    }
  }, []);
  return {
    statuses,
    setStatuses,
    reset: useCallback(() => setStatuses(null), [setStatuses]),
  };
}
