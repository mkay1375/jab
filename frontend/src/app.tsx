import type { WheelMode } from './lib/graph-camera.ts';
import { TaskGraph } from './components/task-graph.tsx';
import { GraphDisplay, GraphInfo } from './components/graph-navigation.tsx';
import { graphRelations } from './lib/task-graph.ts';
import { LayoutGrid, Network, Sunrise, X } from 'lucide-react';
import { BriefingView } from './components/briefing.tsx';
import { ManageButton, TagManager } from './components/tag-manager.tsx';
import { ColumnMarker } from './components/task-column.tsx';
import { getColumns, AddColumnContext } from './lib/columns.ts';
import { useColumns } from './lib/use-columns.ts';
import {
  ColumnOptions,
  ColumnDialog,
  EmptyColumn,
} from './components/columns.tsx';
import { ColumnGrip } from './components/column-grip.tsx';
import { TagContext, useTagControls } from './lib/task-tags.ts';
import { preferenceStorage } from '../../public/preferences.js';
import { usePreferenceError } from './lib/preference-errors.ts';
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  boardEntries,
  filterEntries,
  groupProjects,
  groupOpenStatuses,
  projectKey,
  projectTarget,
} from '../../public/board-model.js';
import { useBoard } from './lib/board-query.ts';
import { DateCoverage } from './components/date-filter.tsx';
import { useDateFilter } from './lib/date-filter.ts';
import { eventDay, localDay, type DateRange } from './lib/task-dates.ts';
import { useBoardHistory } from './lib/board-history.ts';
import { usePreferences } from './lib/preferences.ts';
import { useTaskActions, type Notify } from './lib/task-actions.ts';
import {
  useColumnLayout,
  useProjectCollapse,
  useStatusFilterState,
  type BoardLane,
} from './lib/board-state.ts';
import { useCardDrag } from './lib/card-drag.ts';
import { useCardMotion, useTaskHighlights } from './lib/card-motion.ts';
import { useNavigation } from './lib/navigation.ts';
import type {
  BoardSnapshot,
  CardClickPreference,
  Task,
  TaskEntry,
} from './lib/types.ts';
import { Icon } from './components/icon.tsx';
import { Button } from './components/ui/button.tsx';
import { SettingsDialog } from './components/settings-dialog.tsx';
import { TodoLane } from './components/todo-lane.tsx';
import { filterTodos } from './lib/todo-view.ts';
import { parsePins } from './lib/project-pins.ts';
import { RecentProjects } from './components/recent-projects.tsx';
import { ProjectFinder } from './components/project-finder.tsx';
import {
  StatusFilter,
  StatusFilterChips,
  StatusNoResults,
} from './components/status-filter.tsx';
import { VirtualLane, type LaneRow } from './components/virtual-lane.tsx';
import { TaskCard, TaskListEntry } from './components/task-card.tsx';
import { TaskDetail } from './components/task-detail.tsx';
import {
  ServerOffsetContext,
  useServerOffset,
  CodexLink,
  ProjectLinks,
  instanceName,
  entryKey,
} from './components/task-shared.tsx';

const windowThreshold = 40;

const emptyBoard: BoardSnapshot = {
  serverNow: 0,
  historySince: 0,
  hasMore: false,
  loadedDays: 0,
  lastSync: null,
  refreshing: false,
  githubRefreshing: false,
  sources: {},
  columnLayout: null,
  instances: [],
  tasks: [],
  pollSeconds: 60,
  autoResolve: {
    enabled: true,
    resolvePulls: true,
    delaySeconds: 30,
    shortTaskSeconds: 120,
    maxUserMessages: 3,
  },
};
interface Filters {
  range?: DateRange | null;
  tagIds?: string[];
  match?: 'any' | 'all';
  pinned?: string | null;
  project: string;
  instance: string;
  origin?: string;
  today: boolean;
  showOrphans?: boolean;
  search: string;
  attention: boolean;
  statuses: string[] | null;
  sort: 'status' | 'created';
}
interface ProjectGroup {
  key: string;
  name: string;
  entries: TaskEntry[];
}
interface StatusGroup {
  key: string;
  name: string;
  entries: TaskEntry[];
}
interface RenderModel {
  board: BoardSnapshot | undefined;
  filters: Filters;
  view: 'board' | 'list' | 'graph';
  mobileLane: BoardLane;
  cardClick: CardClickPreference;
}
export function boardView(
  entries: TaskEntry[],
  filters: Filters,
  now = new Date(),
) {
  const filter = filterEntries as (
    entries: TaskEntry[],
    filters: Filters,
    now: Date,
  ) => TaskEntry[];
  const { range } = filters;
  const dated = range
    ? entries.filter((entry) => {
        const day = eventDay(entry, range.field);
        return day !== null && day >= range.start && day <= range.end;
      })
    : entries;
  const select = (overrides: Partial<Filters> = {}) =>
    filter(
      dated,
      { ...filters, today: !range && filters.today, ...overrides },
      now,
    );
  const visible = select();
  return {
    visible,
    dateEntries: () =>
      range || filters.today
        ? filter(entries, { ...filters, today: false }, now)
        : visible,
    originEntries: filters.origin ? select({ origin: '' }) : undefined,
    tagEntries: select({ tagIds: [] }),
    statusEntries: select({ statuses: null }),
    sidebar: select({ project: '' }),
    attention: select({ attention: true }),
  };
}

interface FocusSnapshot {
  key: string;
  role?: string;
  action?: string;
  element: HTMLElement;
}
export class TaskFocusBoundary extends Component<
  { entries: TaskEntry[]; children: ReactNode },
  object,
  FocusSnapshot | null
> {
  getSnapshotBeforeUpdate() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const key =
      active.dataset.taskFocusKey ||
      active.closest<HTMLElement>('[data-highlight-key]')?.dataset.highlightKey;
    return key
      ? {
          key,
          role: active.dataset.taskFocusRole,
          action: active.dataset.taskFocusAction,
          element: active,
        }
      : null;
  }
  componentDidUpdate(
    _previous: Readonly<{ entries: TaskEntry[]; children: ReactNode }>,
    _state: object,
    snapshot: FocusSnapshot | null,
  ) {
    if (
      !snapshot ||
      (snapshot.element.isConnected && snapshot.element.getClientRects().length)
    )
      return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== snapshot.element &&
      active.isConnected &&
      active.getClientRects().length
    )
      return;
    const controls = [
      ...document.querySelectorAll<HTMLElement>('[data-task-focus-key]'),
    ];
    const replacement = controls.find((element) => {
      const key =
        element.dataset.taskFocusKey ||
        element.closest<HTMLElement>('[data-highlight-key]')?.dataset
          .highlightKey;
      return (
        key === snapshot.key &&
        !element.closest('[inert]') &&
        element.dataset.taskFocusRole === snapshot.role &&
        element.dataset.taskFocusAction === snapshot.action &&
        element.getClientRects().length
      );
    });
    const entry = this.props.entries.find(
      (value) => entryKey(value) === snapshot.key,
    );
    (
      replacement ||
      (entry
        ? document.querySelector<HTMLElement>(
            '#lane-' + entry.lane + ' .column-toggle',
          )
        : null)
    )?.focus({ preventScroll: true });
  }
  render() {
    return this.props.children;
  }
}

function ProjectActions({
  group,
  board,
  notify,
}: {
  group: ProjectGroup;
  board: BoardSnapshot;
  notify: Notify;
}) {
  const task = projectTarget(group.entries) as Task | undefined;
  const urls = [
    ...new Set(
      group.entries
        .map((entry) => entry.task.repositoryUrl)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  return (
    <>
      {task?.projectOpenUrl && (
        <CodexLink
          className="project-codex-link"
          url={task.projectOpenUrl}
          notify={notify}
          data-project-open={task.projectOpenUrl}
          title={`New chat in ${group.name} · ${instanceName(board, task)} · ${task.mainProjectFolder || task.projectFolder || task.cwd}`}
          aria-label={`Open ${group.name} in Codex for a new chat`}
        >
          <Icon name="chatgpt" />
        </CodexLink>
      )}
      {urls.map((url) => (
        <a
          key={url}
          className="project-repo-link"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open ${group.name} on GitHub · ${url}`}
          aria-label={`Open ${group.name} repository on GitHub`}
        >
          <Icon name="github" />
        </a>
      ))}
    </>
  );
}

function useDay() {
  // A board update can deliver the next day's history window before the
  // minute timer fires. Use the same current day for relative presets.
  const day = localDay(Date.now());
  const [, setDay] = useState(day);
  useEffect(() => {
    const update = () => setDay(localDay(Date.now()));
    const timer = setInterval(update, 60000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return day;
}

export function BoardApp() {
  const { board, sync, load, refresh, applyBoard } = useBoard();
  const preferences = usePreferences();
  const preferenceError = usePreferenceError();
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const resize = useRef<HTMLDivElement>(null);
  const boardRoot = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const display = useRef<HTMLDetailsElement>(null);
  const navigation = useNavigation(root, rail, content, resize);
  const [toast, setToast] = useState<{
    message: string;
    undo?: () => void;
  } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const notify = useCallback<Notify>((message, undo) => {
    clearTimeout(toastTimer.current);
    setToast({ message, undo });
    toastTimer.current = setTimeout(() => setToast(null), undo ? 10000 : 4500);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const actions = useTaskActions({ board, applyBoard, load, notify });
  const columns = useColumnLayout(board?.columnLayout, notify, boardRoot);
  const projects = useProjectCollapse();
  const statusFilter = useStatusFilterState();
  const tags = useTagControls(board, applyBoard);
  // Keep the board's Undo live across Graph, which unmounts the shortcuts.
  const [closedProjects, setClosedProjects] = useState(() =>
    parsePins(preferenceStorage.getItem('jab-closed-projects')),
  );
  const [selectedProject, setSelectedProject] = useState('');
  const [instance, setInstance] = useState('');
  const [origin, setOrigin] = useState('');
  const [showOrphans, setShowOrphans] = useState(false);
  const [today, setToday] = useState(true);
  const [search, setSearch] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [sort, setSort] = useState<'status' | 'created'>(() => {
    try {
      return preferenceStorage.getItem('jab-sort') === 'created'
        ? 'created'
        : 'status';
    } catch {
      return 'status';
    }
  });
  const [view, setView] = useState<RenderModel['view']>('board');
  const [graphBranch, setGraphBranch] = useState(false);
  const [graphFull, setGraphFull] = useState(false);
  const [wheel, setWheel] = useState<WheelMode>('auto');
  const [graphTime, setGraphTime] = useState(true);
  const [graphToday, setGraphToday] = useState(false);
  const [openOnly, setOpenOnly] = useState(false);
  const [linkedOnly, setLinkedOnly] = useState<boolean | null>(null);
  const [graphTarget, setGraphTarget] = useState<{
    id: string;
    sequence: number;
  } | null>(null);
  const jumpSequence = useRef(0);
  // A jump can reveal a task outside the saved status selection.
  const [ignoreGraphStatus, setIgnoreGraphStatus] = useState(false);
  const [mobileLane, setMobileLane] = useState<BoardLane>('open');
  const [selectedTask, setSelectedTask] = useState<string | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);
  const [lastTag, setLastTag] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [briefing, setBriefing] = useState(false);
  const [briefingSettings, setBriefingSettings] = useState(false);
  function showBriefing(show: boolean) {
    drag.cancel();
    navigation.close();
    setBriefing(show);
  }
  const [finderOpen, setFinderOpen] = useState(false);
  const history = useBoardHistory(board, applyBoard, load, () => {
    setToday(false);
    setGraphToday(false);
  });
  const day = useDay();
  const dates = useDateFilter(day, board, history);
  const [draggedKey, setDraggedKey] = useState<string>();
  const dragging = Boolean(draggedKey);
  const [editingCount, setEditingCount] = useState(0);
  const editingKeys = useRef(new Set<string>());
  const editingCallbacks = useRef(new Map<string, (active: boolean) => void>());
  const editingHandler = (key: string) => {
    let handler = editingCallbacks.current.get(key);
    if (!handler) {
      handler = (active) => {
        if (active) editingKeys.current.add(key);
        else editingKeys.current.delete(key);
        setEditingCount(editingKeys.current.size);
      };
      editingCallbacks.current.set(key, handler);
    }
    return handler;
  };
  const liveEntries = useMemo(
    () => boardEntries(board || {}) as TaskEntry[],
    [board],
  );
  const highlights = useTaskHighlights(liveEntries, preferences.soundEnabled);
  const displayedHighlights = useRef(highlights);
  // React must keep card classes stable while the drag controller owns the lift.
  // Releasing the lift uses the live map, including highlights that expired meanwhile.
  if (!dragging) displayedHighlights.current = highlights;
  const [dragAnnouncement, setDragAnnouncement] = useState('');
  const drag = useCardDrag(boardRoot, {
    entries: liveEntries,
    canDrag: (entry) =>
      !editingKeys.current.size && !actions.pending.has(entry.task.id),
    move: (entry, lane) => actions.moveTask(entry.task, lane, 'drag'),
    onActiveChange: setDraggedKey,
    announce: setDragAnnouncement,
  });
  const filters: Filters = {
    range: dates.range,
    project: selectedProject,
    instance,
    origin: board?.autoResolve.showGenerated ? origin : '',
    today: view === 'graph' ? graphToday : today,
    showOrphans,
    search,
    attention: attentionOnly,
    statuses:
      view === 'graph' && ignoreGraphStatus ? null : statusFilter.statuses,
    tagIds: tags.tagIds,
    match: tags.match,
    pinned: tags.pinned,
    sort,
  };
  const model = useRef<RenderModel>({
    board,
    filters,
    view,
    mobileLane,
    cardClick: preferences.cardClick,
  });
  if (!dragging && !editingCount)
    model.current = {
      board,
      filters,
      view,
      mobileLane,
      cardClick: preferences.cardClick,
    };
  const shown = model.current;
  const shownBoard = shown.board || emptyBoard;
  const definitions = getColumns(shownBoard);
  const boardLanes = definitions.map((c) => c.id);
  const laneNames = Object.fromEntries(definitions.map((c) => [c.id, c.name]));
  const controls = useColumns(shownBoard, applyBoard, notify, () =>
    setView('board'),
  );
  const addColumn = useCallback(
    (task?: Task) => controls.open({ kind: 'add', task }),
    [controls.open],
  );
  const serverOffset = useServerOffset(board?.serverNow ?? 0);
  const { tasks, tags: taskTags, columns: taskColumns } = shownBoard;
  const entries = useMemo(
    () =>
      boardEntries({
        tasks,
        tags: taskTags,
        columns: taskColumns,
      }) as TaskEntry[],
    [tasks, taskTags, taskColumns],
  );
  const filtered = useMemo(
    () => boardView(entries, shown.filters),
    [
      entries,
      shown.filters.project,
      shown.filters.instance,
      shown.filters.origin,
      shown.filters.today,
      shown.filters.range,
      shown.filters.showOrphans,
      shown.filters.search,
      shown.filters.attention,
      shown.filters.statuses,
      shown.filters.tagIds,
      shown.filters.match,
      shown.filters.pinned,
      shown.filters.sort,
      day,
    ],
  );
  const graphActive = shown.view === 'graph' && !briefing;
  const graphEntries = useMemo(
    () =>
      shown.filters.showOrphans
        ? entries
        : entries.filter(({ task }) => !task.attachedParentId),
    [entries, shown.filters.showOrphans],
  );
  const needRelations = graphActive || !!selectedTask;
  const relations = useMemo(
    () => graphRelations(needRelations ? graphEntries : []),
    [needRelations, graphEntries],
  );
  const { result, onlyLinked } = useMemo(() => {
    const linked = (id: string) =>
      relations.parent.has(id) || relations.children.has(id);
    const inColumn = (entry: TaskEntry) => !openOnly || entry.lane === 'open';
    // Keep every project reachable from the sidebar, even without creation links.
    const onlyLinked =
      graphActive &&
      (linkedOnly ?? (graphTarget ? linked(graphTarget.id) : false));
    const matches = (entry: TaskEntry) =>
      inColumn(entry) && (!onlyLinked || linked(entry.task.id));
    const result =
      graphActive && (onlyLinked || openOnly)
        ? {
            ...filtered,
            dateEntries: () => filtered.dateEntries().filter(matches),
            visible: filtered.visible.filter(matches),
            statusEntries: filtered.statusEntries.filter(matches),
            originEntries: filtered.originEntries?.filter(matches),
            tagEntries: filtered.tagEntries.filter(matches),
            attention: filtered.attention.filter(matches),
          }
        : filtered;
    return { result, onlyLinked };
  }, [graphActive, graphTarget, linkedOnly, openOnly, filtered, relations]);
  const { visible } = result;
  const dateEntries = useMemo(
    () => (dates.page === 'date' ? result.dateEntries() : []),
    [dates.page, result],
  );
  const full = graphActive && graphFull && visible.length > 0;
  useEffect(() => {
    if (!full) setGraphFull(false);
  }, [full]);
  // A filter can leave only an offscreen column populated on narrow boards.
  const tagSelection = JSON.stringify([
    shown.filters.tagIds,
    shown.filters.match,
  ]);
  useEffect(() => {
    const board = boardRoot.current;
    if (
      !board ||
      (!shown.filters.range &&
        !shown.filters.origin &&
        !shown.filters.tagIds?.length) ||
      board.scrollWidth <= board.clientWidth
    )
      return;
    const frame = board.getBoundingClientRect();
    const lanes = Array.from(
      board.querySelectorAll<HTMLElement>('.lane:not(.column-collapsed)'),
    ).filter((lane) => lane.querySelector('.task-card'));
    if (
      !lanes.length ||
      lanes.some((lane) => {
        const bounds = lane.getBoundingClientRect();
        return bounds.left >= frame.left && bounds.right <= frame.right;
      })
    )
      return;
    board.scrollLeft += lanes[0].getBoundingClientRect().left - frame.left - 3;
  }, [
    tagSelection,
    shown.filters.origin,
    shown.view,
    shown.filters.range,
    dates.status,
  ]);
  const groups = groupProjects(entries) as ProjectGroup[];
  const currentProject = groups.find(
    (group) => group.key === shown.filters.project,
  );
  const target = projectTarget(currentProject?.entries || []) as
    Task | undefined;
  const folder =
    target?.mainProjectFolder || target?.projectFolder || target?.cwd;
  const noStatusMatches =
    !graphActive &&
    (shown.filters.range ||
      shown.filters.statuses !== null ||
      Boolean(shown.filters.tagIds?.length)) &&
    Boolean(shown.board) &&
    !visible.length;
  const contextKey = JSON.stringify([
    shown.filters,
    shown.view,
    shown.mobileLane,
  ]);
  const layoutKey = JSON.stringify(
    graphActive
      ? []
      : boardLanes.map((lane) => [
          lane,
          (
            groupProjects(
              visible.filter((entry) => entry.lane === lane),
            ) as ProjectGroup[]
          ).map((group) => [
            group.key,
            lane === 'open'
              ? (groupOpenStatuses(group.entries) as StatusGroup[]).map(
                  (status) => [status.key, status.entries.map(entryKey)],
                )
              : group.entries.map(entryKey),
          ]),
        ]),
  );
  useCardMotion(boardRoot, contextKey, layoutKey, visible);
  const changeFilters = (change: () => void) => {
    drag.cancel();
    setGraphTarget(null);
    setGraphBranch(false);
    change();
  };
  const changeStatuses = (value: readonly string[] | null) =>
    changeFilters(() => {
      setIgnoreGraphStatus(false);
      statusFilter.setStatuses(value);
    });
  const chooseProject = (key: string, toggle = true) =>
    changeFilters(() => {
      if (graphActive) {
        setLinkedOnly(null);
        setGraphFull(false);
      }
      setSelectedProject((current) => (toggle && current === key ? '' : key));
      if (key) setAttentionOnly(false);
      navigation.close();
    });
  const resetTaskFilters = () => {
    if (graphActive) {
      setGraphToday(false);
      setLinkedOnly(false);
      setOpenOnly(false);
    } else setToday(false);
    setShowOrphans(false);
    setInstance('');
    setOrigin('');
    dates.reset();
    statusFilter.reset();
    tags.clearTags();
  };
  const clearFilters = () =>
    changeFilters(() => {
      setSelectedProject('');
      setSearch('');
      setAttentionOnly(false);
      resetTaskFilters();
      searchInput.current?.focus();
    });
  const openManager = useCallback(() => {
    drag.cancel();
    navigation.close();
    if (display.current) display.current.open = false;
    setManagerOpen(true);
  }, [drag.cancel, navigation.close]);
  function viewTag(id: string) {
    setBriefing(false);
    setSelectedTask(null);
    clearFilters();
    setShowOrphans(
      liveEntries.some(
        ({ task }) => task.attachedParentId && task.tagIds?.includes(id),
      ),
    );
    tags.focusTag(id);
    setManagerOpen(false);
    requestAnimationFrame(() => {
      document
        .querySelector('.board-controls')
        ?.scrollIntoView?.({ block: 'nearest' });
      document
        .querySelector<HTMLElement>('.active-filters .remove-tag')
        ?.focus({ preventScroll: true });
    });
  }
  const openDetails = useCallback(
    (entry: TaskEntry) => {
      if (editingKeys.current.size) return;
      drag.cancel();
      setSelectedTask(entryKey(entry));
    },
    [drag.cancel],
  );
  const showInGraph = useCallback(
    (entry: TaskEntry) => {
      if (editingKeys.current.size) return;
      drag.cancel();
      navigation.close();
      setSelectedTask(null);
      setBriefing(false);
      setView('graph');
      setSelectedProject('');
      setInstance('');
      setOrigin('');
      setSearch('');
      setAttentionOnly(false);
      setGraphToday(false);
      dates.reset();
      setShowOrphans(Boolean(entry.task.attachedParentId));
      setOpenOnly(false);
      setIgnoreGraphStatus(true);
      tags.clearTags();
      setLinkedOnly(null);
      setGraphTarget({ id: entry.task.id, sequence: ++jumpSequence.current });
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.task-graph')?.focus(),
      );
    },
    [drag.cancel, navigation.close, tags.clearTags, dates.reset],
  );
  const selectedEntry = selectedTask
    ? liveEntries.find((entry) => entryKey(entry) === selectedTask) || null
    : null;
  useEffect(() => {
    if (!board) return;
    if (
      selectedProject &&
      !liveEntries.some((entry) => projectKey(entry.task) === selectedProject)
    )
      setSelectedProject('');
    if (instance && !board.instances.some((value) => value.id === instance))
      setInstance('');
    if (!board.autoResolve.showGenerated) setOrigin('');
    if (selectedTask && !selectedEntry) setSelectedTask(null);
  }, [
    board,
    liveEntries,
    selectedProject,
    instance,
    selectedTask,
    selectedEntry,
  ]);
  const priorSnapshot = useRef<BoardSnapshot | undefined>(undefined);
  useEffect(() => {
    if (!board) return;
    const previous = priorSnapshot.current;
    const resolved = board.tasks.filter(
      (task) =>
        task.autoResolve?.state === 'resolved' &&
        previous?.tasks.some(
          (before) =>
            before.id === task.id &&
            before.autoResolve?.state === 'pending' &&
            before.autoResolve.turnId === task.autoResolve?.turnId,
        ),
    );
    priorSnapshot.current = board;
    if (resolved.length === 1)
      notify(
        resolved[0].codexGenerated
          ? 'Automated chat moved to Resolved.'
          : 'Quick task automatically moved to Resolved.',
        () => void actions.moveTask(resolved[0], 'open'),
      );
    else if (resolved.length > 1)
      notify(`${resolved.length} tasks automatically moved to Resolved.`);
  }, [board, notify, actions.moveTask]);
  const [arrivalKey, setArrivalKey] = useState<string>();
  const priorRenderedBoard = useRef<BoardSnapshot | undefined>(undefined);
  useEffect(() => {
    const rendered = shown.board;
    if (!rendered) return;
    const previous = priorRenderedBoard.current;
    priorRenderedBoard.current = rendered;
    const started = previous?.drafts?.find(
      (draft) =>
        draft.status !== 'review' &&
        !rendered.drafts?.some((row) => row.id === draft.id) &&
        rendered.tasks.some(
          (task) =>
            task.id === draft.id && task.instanceId === draft.instanceId,
        ),
    );
    if (started && !dragging && !briefing && view === 'board') {
      const entry = visible.find((item) => item.task.id === started.id);
      if (entry?.lane === 'open') {
        notify('Todo moved to Open.');
        // Materialize a new chat even when its project is far offscreen.
        setArrivalKey(entryKey(entry));
        if (columns.collapsed.has('open')) columns.toggle('open');
        const key = projectKey(entry.task);
        if (projects.isCollapsed('open', key)) projects.toggle('open', key);
        requestAnimationFrame(() => {
          const cards = boardRoot.current?.querySelectorAll<HTMLElement>(
            '#lane-open [data-drag-task]',
          );
          const card =
            cards &&
            Array.from(cards).find(
              (node) => node.dataset.dragTask === entryKey(entry),
            );
          setArrivalKey(undefined);
          card?.classList.add('todo-arrival');
          card?.scrollIntoView?.({
            block: 'nearest',
            inline: navigation.mobile ? 'center' : 'nearest',
          });
        });
      }
    }
  }, [shown.board]);
  const shortcuts = useRef({
    dragging,
    finderOpen,
    mobileLane,
    boardLanes,
    changeFilters,
    navigation,
    setFinderOpen,
  });
  shortcuts.current = {
    dragging,
    finderOpen,
    mobileLane,
    boardLanes,
    changeFilters,
    navigation,
    setFinderOpen,
  };
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      const current = shortcuts.current;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!current.finderOpen && document.querySelector('dialog[open]'))
          return;
        drag.cancel();
        current.navigation.close();
        setFinderOpen(!current.finderOpen);
        return;
      }
      const lane =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-lane]')
          : null;
      if (lane && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const { boardLanes } = current;
        const index = boardLanes.indexOf(current.mobileLane);
        const next =
          boardLanes[
            (index + (event.key === 'ArrowRight' ? 1 : boardLanes.length - 1)) %
              boardLanes.length
          ];
        current.changeFilters(() => setMobileLane(next));
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`[data-lane="${next}"]`)?.focus(),
        );
        return;
      }
      if (
        event.defaultPrevented ||
        current.dragging ||
        document.querySelector('dialog[open]') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (document.activeElement instanceof HTMLElement &&
          (document.activeElement.matches('input,textarea,select') ||
            document.activeElement.isContentEditable))
      )
        return;
      if (event.key === 'Escape') setGraphFull(false);
      if (event.key === '/') {
        event.preventDefault();
        if (document.querySelector('[data-graph="full"]')) {
          setGraphFull(false);
          requestAnimationFrame(() => searchInput.current?.focus());
        } else searchInput.current?.focus();
      }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [drag.cancel]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !display.current?.contains(event.target) &&
        display.current
      )
        display.current.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('select')?.matches(':open')
      )
        return;
      if (event.key === 'Escape' && display.current?.open) {
        display.current.open = false;
        display.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('click', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const renderCard = (entry: TaskEntry) => (
    <TaskCard
      key={entryKey(entry)}
      entry={entry}
      board={shownBoard}
      cardClick={shown.cardClick}
      dateField={shown.filters.range?.field}
      runtimeIndicator={preferences.runtimeIndicator}
      actions={actions}
      onOpenDetails={openDetails}
      onEditingChange={editingHandler(entryKey(entry))}
      highlight={displayedHighlights.current.get(entryKey(entry))}
    />
  );
  function laneGroups(lane: BoardLane, laneEntries: TaskEntry[]) {
    const grouped = groupProjects(laneEntries) as ProjectGroup[];
    const custom = definitions.find((c) => c.id === lane && c.color);
    if (!grouped.length && custom && !entries.some((e) => e.lane === lane))
      return <EmptyColumn column={custom} controls={controls} />;
    if (!grouped.length)
      return (
        <li className="empty">
          {dates.status
            ? dates.status === 'loading'
              ? 'Loading older tasks…'
              : 'Results are incomplete.'
            : !shown.board
              ? 'Connecting to Codex…'
              : shown.filters.attention
                ? 'No tasks need attention here.'
                : shown.filters.range ||
                    shown.filters.search ||
                    shown.filters.project ||
                    shown.filters.instance ||
                    shown.filters.origin ||
                    shown.filters.statuses !== null
                  ? 'No matching tasks. Try changing your filters.'
                  : custom
                    ? 'No matching tasks. Try changing your filters.'
                    : lane === 'later'
                      ? 'Tasks you want to revisit will appear here.'
                      : lane === 'open'
                        ? 'Active chats will appear here.'
                        : 'Completed chats will appear here.'}
        </li>
      );
    const windowed = laneEntries.length > windowThreshold;
    const pinned = new Set(editingKeys.current);
    if (draggedKey) pinned.add(draggedKey);
    if (arrivalKey) pinned.add(arrivalKey);
    const rows: LaneRow[] = [];
    const groups = grouped.map((group, groupIndex) => {
      const key = JSON.stringify([lane, group.key]);
      const collapsed = projects.isCollapsed(lane, group.key);
      const cardsId = 'project-tasks-' + encodeURIComponent(key);
      const projectHeader = (
        <h3 className="group-header" title={group.key}>
          <button
            type="button"
            className="project-collapse"
            data-project-collapse={key}
            data-project-name={group.name}
            aria-expanded={!collapsed}
            aria-controls={windowed ? undefined : cardsId}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${group.name}`}
            onClick={() => projects.toggle(lane, group.key)}
          >
            <Icon name="chevron" />
          </button>
          <Icon name="folder" />
          <ProjectLinks
            entries={group.entries}
            name={group.name}
            board={shownBoard}
            notify={notify}
          />
          <small>{group.entries.length}</small>
        </h3>
      );
      const statuses =
        lane === 'open'
          ? (groupOpenStatuses(group.entries) as StatusGroup[])
          : null;
      const statusHeader = (status: StatusGroup) => (
        <h4 className="status-group-header">
          {status.name} · {status.entries.length}
        </h4>
      );
      if (windowed) {
        rows.push({
          key: 'project:' + group.key,
          estimate: groupIndex ? 55 : 35,
          render: () => (
            <div
              className={collapsed ? 'project-collapsed' : undefined}
              style={{ paddingTop: groupIndex ? 20 : 0 }}
            >
              {projectHeader}
            </div>
          ),
        });
        const addCard = (entry: TaskEntry) =>
          rows.push({
            key: entryKey(entry),
            estimate: collapsed ? 0 : 180,
            render: () => (
              <ul
                className="project-tasks"
                role="presentation"
                hidden={collapsed}
              >
                {renderCard(entry)}
              </ul>
            ),
          });
        if (collapsed) {
          // A folded project may still own an unsaved inline edit.
          if (pinned.size)
            group.entries
              .filter((entry) => pinned.has(entryKey(entry)))
              .forEach(addCard);
        } else if (statuses) {
          statuses.forEach((status, index) => {
            rows.push({
              key: JSON.stringify([group.key, status.key]),
              estimate: index ? 40 : 24,
              render: () => (
                <div style={{ paddingTop: index ? 16 : 0 }}>
                  {statusHeader(status)}
                </div>
              ),
            });
            status.entries.forEach(addCard);
          });
        } else group.entries.forEach(addCard);
        return null;
      }
      return (
        <li
          className={'group' + (collapsed ? ' project-collapsed' : '')}
          key={group.key}
          data-render-key={group.key}
        >
          {projectHeader}
          <div className="project-content">
            <ul className="project-tasks" id={cardsId}>
              {statuses
                ? statuses.map((status) => (
                    <li
                      className="status-group"
                      key={status.key}
                      data-render-key={status.key}
                    >
                      {statusHeader(status)}
                      <ul aria-label={`${group.name}: ${status.name}`}>
                        {status.entries.map(renderCard)}
                      </ul>
                    </li>
                  ))
                : group.entries.map(renderCard)}
            </ul>
          </div>
        </li>
      );
    });
    if (!windowed) return groups;
    return (
      <VirtualLane
        rows={rows}
        pinned={pinned}
        collapsed={columns.collapsed.has(lane)}
      />
    );
  }
  const showTodos =
    !shown.filters.range &&
    !shown.filters.attention &&
    shown.filters.statuses === null &&
    !shown.filters.tagIds?.length &&
    !shown.filters.origin;
  const layoutLanes = showTodos ? ['todo', ...boardLanes] : boardLanes;
  const focusOpen = layoutLanes.every(
    (lane) => columns.collapsed.has(lane) === (lane !== 'open'),
  );
  const projectCount = new Set(visible.map((entry) => projectKey(entry.task)))
    .size;
  const navLabel = navigation.mobile
    ? 'Open navigation'
    : navigation.open
      ? 'Collapse sidebar'
      : 'Expand sidebar';
  const error = preferenceError || actions.error || history.error;
  const issues = Object.values(board?.sources || {})
    .filter(Boolean)
    .join(' ');
  const tagContext = useMemo(
    () => ({ ...tags, openManager }),
    [tags, openManager],
  );
  const contentView = (
    <TagContext.Provider value={tagContext}>
      <p id="card-drag-help" className="sr-only">
        Use the grip in the task header to drag a card to another lane. With the
        keyboard, press Enter or Space to pick up, use arrow keys to choose a
        lane, then Enter or Space to drop. Escape cancels.
      </p>
      <p id="task-auto-help" className="sr-only">
        The Clock check icon controls automatic resolution. Accent color means
        On; gray means Off. Click or press Space to toggle it. Tasks follow
        Settings until overridden; Use Settings in task details restores the
        default. Eligibility rules still apply.
      </p>
      <p
        id="card-drag-status"
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {dragAnnouncement}
      </p>
      <p
        id="task-action-status"
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {actions.announcement}
      </p>
      <div className="app" ref={root}>
        <aside
          className="rail"
          id="rail"
          aria-label="Workspace navigation"
          ref={rail}
        >
          <a className="brand" aria-label="JAB" href="/" id="home-link">
            <span className="logo">
              <Icon name="logo" />
            </span>
            jab.
          </a>
          <button
            className="nav-item go-to-project"
            id="go-to-project"
            aria-label="Go to project"
            title="Go to project (⌘K / Ctrl+K)"
            onClick={() => {
              drag.cancel();
              navigation.close();
              setFinderOpen(true);
            }}
          >
            <Icon name="search" />
            <span>Go to project</span>
            <kbd>⌘ K</kbd>
          </button>
          <nav className="workspace-views" aria-label="Views">
            <button
              type="button"
              className={'nav-item' + (!briefing ? ' active' : '')}
              aria-current={!briefing ? 'page' : undefined}
              aria-label="Task board"
              title="Task board"
              onClick={() => showBriefing(false)}
            >
              <Icon name="board" />
              Task board
            </button>
            <button
              type="button"
              className={'nav-item' + (briefing ? ' active' : '')}
              aria-current={briefing ? 'page' : undefined}
              aria-label="Daily briefing"
              title="Daily briefing"
              onClick={() => showBriefing(true)}
            >
              <Sunrise aria-hidden="true" className="icon" />
              Daily briefing
            </button>
          </nav>
          <p className="section-label">Projects</p>
          <nav className="project-nav" aria-label="Projects">
            <button
              type="button"
              className={
                'nav-item all-projects' +
                (!shown.filters.project ? ' active' : '')
              }
              aria-label="All projects"
              aria-current={!shown.filters.project ? 'page' : undefined}
              title="All projects"
              onClick={() => chooseProject('')}
            >
              <LayoutGrid className="icon" aria-hidden="true" />
              <span className="project-name">All projects</span>
              <span className="count">{result.sidebar.length}</span>
            </button>
            <div id="project-nav">
              {groups.map((group) => (
                <div
                  key={group.key}
                  className={
                    'nav-item' +
                    (shown.filters.project === group.key ? ' active' : '')
                  }
                >
                  <button
                    className="project-select"
                    data-project={group.key}
                    title={`${group.name} (${group.key})`}
                    aria-label={group.name}
                    aria-current={
                      shown.filters.project === group.key ? 'page' : undefined
                    }
                    onClick={() => chooseProject(group.key)}
                  >
                    <span className="project-mark" />
                    <span className="project-name">{group.name}</span>
                  </button>
                  <ProjectActions
                    group={group}
                    board={shownBoard}
                    notify={notify}
                  />
                  <span className="count">
                    {
                      result.sidebar.filter(
                        (entry) => projectKey(entry.task) === group.key,
                      ).length
                    }
                  </span>
                </div>
              ))}
            </div>
          </nav>
          <div className="rail-bottom">
            <div className="instances-mini">
              <p className="section-label">Codex instances</p>
              <div id="instance-summary">
                {(board?.instances || []).map((value) => (
                  <div className="row" key={value.id}>
                    <i
                      className={'online' + (value.enabled ? '' : ' paused')}
                    />
                    <span>
                      {value.distro
                        ? 'WSL · ' + value.distro + ' · ' + value.name
                        : value.name}
                    </span>
                    <span>{value.enabled ? 'Sync on' : 'Paused'}</span>
                  </div>
                ))}
              </div>
            </div>
            <ManageButton sidebar />
            <button
              className="nav-item"
              id="settings"
              aria-label="Board settings"
              title="Board settings"
              onClick={() => {
                if (board) {
                  drag.cancel();
                  navigation.close();
                  setSettingsOpen(true);
                }
              }}
            >
              <Icon name="settings" />
              Board settings
            </button>
          </div>
          <div
            id="sidebar-resize"
            className="sidebar-resize"
            role="separator"
            tabIndex={0}
            aria-label="Resize sidebar"
            aria-orientation="vertical"
            aria-controls="rail"
            title="Drag to resize; arrow keys adjust width; double-click to reset"
            ref={resize}
          />
        </aside>
        <button
          className="mobile-backdrop"
          id="nav-backdrop"
          aria-label="Close navigation"
          onClick={() => {
            navigation.close();
            document.getElementById('mobile-menu')?.focus();
          }}
        />
        <div className="content" ref={content}>
          <header className="topbar">
            <div className="crumb">
              <button
                className="icon-btn mobile-menu"
                id="mobile-menu"
                aria-label={navLabel}
                title={navLabel}
                aria-expanded={navigation.open}
                aria-controls="rail"
                onClick={navigation.toggle}
              >
                <Icon name={navigation.mobile ? 'menu' : 'sidebar'} />
              </button>
              <span className="workspace-crumb">Workspace</span>
              <span className="separator">/</span>
              <strong id="breadcrumb">
                {currentProject?.name ||
                  (briefing
                    ? 'All projects'
                    : shown.filters.attention
                      ? 'Needs attention'
                      : 'All tasks')}
              </strong>
            </div>
            <div className="sync-controls">
              <span>
                <i className="online" />{' '}
                <span id="sync-status" role="status">
                  {sync.text}
                </span>
              </span>
              <button
                className="icon-btn"
                id="refresh"
                aria-label="Sync now"
                title="Sync now"
                disabled={sync.busy}
                aria-busy={sync.busy}
                onClick={() => void refresh()}
              >
                <Icon
                  name="refresh"
                  className={sync.busy ? 'spin' : undefined}
                />
              </button>
            </div>
          </header>
          {briefing &&
            (board ? (
              <BriefingView
                key={JSON.stringify([
                  selectedProject,
                  board.briefing?.instanceId,
                  board.briefing?.notes,
                  board.briefing?.chats,
                  board.briefing?.context ?? false,
                  board.briefing?.other,
                  board.instances,
                ])}
                day={day}
                settings={board.briefing}
                instances={board.instances}
                project={selectedProject}
                projectName={currentProject?.name}
                openSettings={() => {
                  setBriefingSettings(true);
                  setSettingsOpen(true);
                }}
                entries={liveEntries}
                actions={actions}
                cardClick={preferences.cardClick}
                openDetails={openDetails}
                notify={notify}
              />
            ) : (
              <p role="status">{sync.text}</p>
            ))}
          <main
            className="main board-main"
            hidden={briefing}
            data-graph={graphActive ? (full ? 'full' : 'active') : undefined}
          >
            <section className="board-controls" aria-label="Board controls">
              <div className="board-controls-row">
                <div className="compact-heading">
                  <div className="compact-title">
                    <h1 id="page-title">
                      {currentProject ? (
                        <ProjectLinks
                          entries={currentProject.entries}
                          name={currentProject.name}
                          board={shownBoard}
                          notify={notify}
                        />
                      ) : (
                        'Task board'
                      )}
                    </h1>
                    <p
                      id="project-folder"
                      hidden={!shown.filters.project || !folder}
                      title={folder || ''}
                    >
                      {folder || ''}
                    </p>
                  </div>
                  <div className="view-tabs" aria-label="View">
                    <button
                      className="view-tab"
                      id="board-view-button"
                      aria-pressed={shown.view === 'board'}
                      onClick={() => changeFilters(() => setView('board'))}
                    >
                      <Icon name="board" />
                      Board
                    </button>
                    <button
                      className="view-tab"
                      id="list-view-button"
                      aria-pressed={shown.view === 'list'}
                      onClick={() => changeFilters(() => setView('list'))}
                    >
                      <Icon name="list" />
                      List
                    </button>
                    <button
                      className="view-tab"
                      id="graph-view-button"
                      aria-pressed={shown.view === 'graph'}
                      onClick={() => changeFilters(() => setView('graph'))}
                    >
                      <Network aria-hidden="true" className="graph-icon" />{' '}
                      Graph
                    </button>
                  </div>
                  <div className="compact-attention">
                    <button
                      className="attention-btn"
                      id="attention-filter"
                      aria-pressed={shown.filters.attention}
                      hidden={
                        !shown.filters.attention && !result.attention.length
                      }
                      onClick={() =>
                        changeFilters(() => setAttentionOnly((value) => !value))
                      }
                    >
                      <Icon name="attention" />
                      <span>
                        <strong id="attention-count">
                          {result.attention.length}{' '}
                          {result.attention.length === 1 ? 'task' : 'tasks'}
                        </strong>
                        {result.attention.length === 1
                          ? ' needs your attention'
                          : ' need your attention'}
                      </span>
                      <Icon name="chevron" />
                    </button>
                  </div>
                </div>
                <div className="compact-toolbar">
                  <label className="search">
                    <Icon name="search" />
                    <input
                      ref={searchInput}
                      id="search"
                      dir="auto"
                      type="search"
                      aria-label="Search tasks"
                      placeholder={
                        navigation.mobile
                          ? 'Search…'
                          : shown.view === 'board' && showTodos
                            ? 'Search tasks and Todos…'
                            : 'Search tasks…'
                      }
                      value={search}
                      onChange={(event) =>
                        changeFilters(() => setSearch(event.target.value))
                      }
                    />
                    <kbd aria-hidden="true">/</kbd>
                  </label>
                  <StatusFilter
                    dates={dates}
                    dateEntries={dateEntries}
                    tagEntries={result.tagEntries}
                    entries={result.statusEntries}
                    visibleCount={visible.length}
                    statuses={shown.filters.statuses}
                    onChange={changeStatuses}
                    instances={board?.instances || []}
                    instance={instance}
                    onInstanceChange={(value) =>
                      changeFilters(() => setInstance(value))
                    }
                    chatOrigin={
                      shownBoard.autoResolve.showGenerated
                        ? {
                            value: shown.filters.origin || '',
                            entries: result.originEntries || visible,
                            change: (value) =>
                              changeFilters(() => setOrigin(value)),
                          }
                        : undefined
                    }
                    showOrphans={showOrphans}
                    onOrphansChange={(value) =>
                      changeFilters(() => setShowOrphans(value))
                    }
                    graphFilters={
                      graphActive
                        ? {
                            openOnly,
                            changeOpen: (value) =>
                              changeFilters(() => setOpenOnly(value)),
                            onlyLinked,
                            changeLinked: (value) =>
                              changeFilters(() => setLinkedOnly(value)),
                          }
                        : undefined
                    }
                    today={shown.filters.today}
                    onTodayChange={(value) =>
                      changeFilters(() =>
                        graphActive ? setGraphToday(value) : setToday(value),
                      )
                    }
                    onReset={() => changeFilters(resetTaskFilters)}
                  />
                  <details
                    className="display-settings"
                    id="display-settings"
                    ref={display}
                  >
                    <summary>
                      <Icon name="theme" />
                      Display
                      <Icon name="chevron" className="display-chevron" />
                    </summary>
                    <div className="display-panel">
                      <strong>Display</strong>
                      <label className="panel-label" htmlFor="task-sort">
                        Sort by
                      </label>
                      <select
                        id="task-sort"
                        aria-label="Sort tasks, newest first"
                        title="Sort tasks, newest first"
                        value={sort}
                        onChange={(event) =>
                          changeFilters(() => {
                            const next =
                              event.target.value === 'created'
                                ? 'created'
                                : 'status';
                            setSort(next);
                            try {
                              preferenceStorage.setItem('jab-sort', next);
                            } catch {
                              /* Sort remains usable without storage. */
                            }
                          })
                        }
                      >
                        <option value="status">Latest status change</option>
                        <option value="created">Creation date</option>
                      </select>
                      {graphActive && (
                        <GraphDisplay
                          time={graphTime}
                          setTime={setGraphTime}
                          preferences={preferences}
                          notify={notify}
                        />
                      )}
                      <div
                        className="column-layout-heading"
                        hidden={graphActive}
                      >
                        <span>
                          {shown.view === 'board'
                            ? 'Column layout'
                            : 'Board columns'}
                        </span>
                        <button
                          id="add-column"
                          aria-haspopup="dialog"
                          disabled={!board || controls.busy}
                          onClick={() => {
                            display.current!.open = false;
                            display.current?.querySelector('summary')?.focus();
                            controls.open({ kind: 'add' });
                          }}
                        >
                          <Icon name="plus" />
                          Add column
                        </button>
                      </div>
                      <div hidden={shown.view !== 'board'}>
                        <div
                          className="column-layout"
                          id="column-layout"
                          aria-label="Column layout"
                        >
                          <Button
                            id="focus-open"
                            aria-pressed={focusOpen}
                            onClick={() => {
                              drag.cancel();
                              columns.focusOpen(['todo', ...boardLanes]);
                              document
                                .getElementById('lane-open')
                                ?.scrollIntoView?.({
                                  block: 'nearest',
                                  inline: 'start',
                                });
                            }}
                          >
                            Focus Open
                          </Button>
                          <Button
                            variant="quiet"
                            id="expand-columns"
                            onClick={() => {
                              drag.cancel();
                              columns.expandAll();
                            }}
                          >
                            Expand all
                          </Button>
                          <Button
                            id="column-width"
                            aria-label="Limit column width"
                            aria-pressed={columns.widthMode === 'limited'}
                            aria-controls="board"
                            title={
                              columns.widthMode === 'limited'
                                ? 'Use full width'
                                : 'Center columns and limit each to 560 px'
                            }
                            onClick={columns.toggleWidth}
                          >
                            <svg
                              className="icon"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path d="M3 5v14M21 5v14M4 12h16m-4-4 4 4-4 4M8 8l-4 4 4 4" />
                            </svg>
                            <span>
                              {columns.widthMode === 'limited'
                                ? 'Limited width'
                                : 'Full width'}
                            </span>
                          </Button>
                        </div>
                        <label className="panel-label" htmlFor="jump-column">
                          Go to column
                        </label>
                        <select
                          id="jump-column"
                          value=""
                          onChange={(event) => {
                            const id = event.target.value;
                            if (!id) return;
                            if (columns.collapsed.has(id)) columns.toggle(id);
                            if (display.current) display.current.open = false;
                            requestAnimationFrame(() => {
                              const lane = document.getElementById(
                                'lane-' + id,
                              );
                              lane?.scrollIntoView?.({
                                block: 'nearest',
                                inline: 'start',
                              });
                              lane
                                ?.querySelector<HTMLButtonElement>(
                                  '.column-toggle',
                                )
                                ?.focus({ preventScroll: true });
                            });
                          }}
                        >
                          <option value="">Choose a column…</option>
                          {showTodos && <option value="todo">Todo</option>}
                          {definitions.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </details>
                </div>
              </div>
              <StatusFilterChips
                dates={dates}
                statuses={shown.filters.statuses}
                visibleCount={visible.length}
                onChange={changeStatuses}
                onReset={() => changeFilters(statusFilter.reset)}
              />
              <DateCoverage dates={dates} />
            </section>
            <StatusNoResults
              onClearDate={shown.filters.range ? dates.reset : undefined}
              statuses={shown.filters.statuses}
              onReset={() => changeFilters(statusFilter.reset)}
              onClearFilters={clearFilters}
              hidden={!noStatusMatches || !!dates.status}
            />
            <div
              className="mobile-lanes"
              id="mobile-lanes"
              role="tablist"
              aria-label="Task lanes"
              hidden={shown.view !== 'board' || noStatusMatches}
            >
              {boardLanes.map((lane) => (
                <button
                  key={lane}
                  role="tab"
                  aria-selected={shown.mobileLane === lane}
                  aria-controls={'lane-' + lane}
                  tabIndex={shown.mobileLane === lane ? 0 : -1}
                  data-lane={lane}
                  onClick={() => changeFilters(() => setMobileLane(lane))}
                >
                  {laneNames[lane]}
                  <span className="lane-count">
                    {visible.filter((entry) => entry.lane === lane).length}
                  </span>
                </button>
              ))}
            </div>
            <div id="issues" role="status" hidden={!issues}>
              {issues}
            </div>
            <div id="action-error" role="alert" hidden={!error}>
              {error}
            </div>
            {graphActive &&
              (visible.length ? (
                <TaskGraph
                  key={JSON.stringify([
                    contextKey,
                    onlyLinked,
                    graphTarget?.sequence,
                    openOnly,
                  ])}
                  project={shown.filters.project}
                  branch={graphBranch}
                  setBranch={setGraphBranch}
                  entries={graphEntries}
                  relations={relations}
                  matches={visible}
                  located={graphTarget?.id ?? null}
                  onlyLinked={onlyLinked}
                  includeDescendants={
                    !openOnly &&
                    !shown.filters.statuses &&
                    !shown.filters.attention &&
                    !shown.filters.origin &&
                    !shown.filters.tagIds?.length &&
                    !shown.filters.range &&
                    !shown.filters.today
                  }
                  onProject={(key) => chooseProject(key, false)}
                  onDetails={openDetails}
                  full={full}
                  setFull={setGraphFull}
                  wheel={wheel}
                  setWheel={setWheel}
                  showTime={graphTime}
                  board={shownBoard}
                />
              ) : (
                <div className="graph-empty" role="status">
                  <Network size={28} aria-hidden="true" />
                  <strong>
                    {!shown.board || dates.status === 'loading'
                      ? 'Loading tasks…'
                      : onlyLinked
                        ? 'No linked tasks match'
                        : 'No matching tasks'}
                  </strong>
                  {shown.board && (
                    <button className="link-control" onClick={clearFilters}>
                      Clear filters
                    </button>
                  )}
                </div>
              ))}
            <TaskFocusBoundary entries={liveEntries}>
              <div
                className={
                  'board' +
                  (columns.widthMode === 'limited' ? ' limited-width' : '')
                }
                id="board"
                ref={boardRoot}
                hidden={shown.view !== 'board' || noStatusMatches}
              >
                {showTodos && !briefing && shown.view === 'board' && board && (
                  <TodoLane
                    board={board}
                    rows={filterTodos(board, shown.filters, liveEntries)}
                    columns={columns}
                    projects={projects}
                    applyBoard={applyBoard}
                    notify={notify}
                    instanceId={instance || target?.instanceId}
                    cwd={
                      !instance || instance === target?.instanceId
                        ? folder
                        : undefined
                    }
                  />
                )}
                {(graphActive ? [] : boardLanes).map((lane, index) => {
                  const laneEntries = visible.filter(
                    (entry) => entry.lane === lane,
                  );
                  const attention = laneEntries.filter(
                    (entry) => entry.status.attention,
                  ).length;
                  const column = definitions[index];
                  const collapsed = columns.collapsed.has(lane);
                  const tasks = laneEntries.map((entry) => entry.task);
                  const busy = tasks.some((task) =>
                    actions.pending.has(task.id),
                  );
                  return (
                    <section
                      className={
                        'lane' +
                        (shown.mobileLane === lane ? ' mobile-active' : '') +
                        (collapsed ? ' column-collapsed' : '') +
                        (!showTodos && index === 0 ? ' first-visible' : '') +
                        (index === boardLanes.length - 1 ? ' last-visible' : '')
                      }
                      id={'lane-' + lane}
                      aria-labelledby={lane + '-title'}
                      key={lane}
                    >
                      <header className="lane-header">
                        <ColumnGrip
                          id={lane}
                          name={column.name}
                          index={index}
                          count={boardLanes.length}
                          onMove={(target: number) =>
                            controls.move(column, target)
                          }
                          onInsert={() =>
                            controls.open({ kind: 'add', after: lane })
                          }
                        />
                        <h2 id={lane + '-title'} className="column-heading">
                          <button
                            className="column-toggle"
                            aria-controls={`lane-${lane}-body`}
                            aria-expanded={!collapsed}
                            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${laneNames[lane]}, ${laneEntries.length} tasks, ${attention} need attention`}
                            title={`${collapsed ? 'Expand' : 'Collapse'} ${laneNames[lane]}`}
                            onClick={() => {
                              drag.cancel();
                              columns.toggle(lane);
                              if (collapsed && navigation.mobile)
                                requestAnimationFrame(() =>
                                  document
                                    .getElementById('lane-' + lane)
                                    ?.scrollIntoView?.({
                                      block: 'nearest',
                                      inline: 'start',
                                    }),
                                );
                            }}
                          >
                            <div className="lane-heading">
                              <ColumnMarker column={column} />
                              <span className="column-name">
                                {laneNames[lane]}
                              </span>
                              <span id={lane + '-count'} className="lane-count">
                                {laneEntries.length}
                              </span>
                            </div>
                            <span className="column-glyph" aria-hidden="true">
                              <svg className="icon" viewBox="0 0 24 24">
                                <path d="m8 7 5 5-5 5M17 5v14" />
                              </svg>
                            </span>
                            <span
                              className="column-attention"
                              hidden={!attention}
                              title={`${attention} tasks need attention`}
                            >
                              ⚠ {attention}
                            </span>
                          </button>
                        </h2>
                        {lane !== 'resolved' && (
                          <button
                            className="icon-btn bulk-done"
                            id={'bulk-done-' + lane}
                            hidden={!tasks.length}
                            disabled={busy}
                            aria-busy={busy}
                            aria-label={`Mark all ${tasks.length} visible ${laneNames[lane]} tasks as done`}
                            title={`Mark all ${tasks.length} visible ${laneNames[lane]} tasks as done`}
                            onClick={() => void actions.markColumnDone(tasks)}
                          >
                            <Icon name="check-all" />
                          </button>
                        )}
                        {column.color && (
                          <ColumnOptions
                            column={column}
                            index={index}
                            count={definitions.length}
                            controls={controls}
                          />
                        )}
                        <span className="lane-hint">
                          {lane === 'open'
                            ? 'In motion'
                            : lane === 'later'
                              ? 'Come back to it'
                              : 'Work completed'}
                        </span>
                      </header>
                      <div
                        className="column-body"
                        id={`lane-${lane}-body`}
                        hidden={collapsed}
                      >
                        <ul
                          id={lane}
                          className="tasks"
                          aria-label={laneNames[lane] + ' tasks'}
                        >
                          {shown.view === 'board' &&
                            (!collapsed ||
                              laneEntries.length <= windowThreshold ||
                              editingCount > 0) &&
                            laneGroups(lane, laneEntries)}
                        </ul>
                      </div>
                    </section>
                  );
                })}
              </div>
              <div
                className="list-view"
                id="list-view"
                hidden={shown.view !== 'list' || noStatusMatches}
              >
                <div className="list-head">
                  <span>Task</span>
                  <span>Project</span>
                  <span>Activity</span>
                  <span className="list-instance">Instance</span>
                </div>
                {shown.view === 'list' && visible.length ? (
                  visible.map((entry) => (
                    <TaskListEntry
                      dateField={shown.filters.range?.field}
                      key={entryKey(entry)}
                      entry={entry}
                      board={shownBoard}
                      cardClick={shown.cardClick}
                      actions={actions}
                      onOpenDetails={openDetails}
                      highlight={displayedHighlights.current.get(
                        entryKey(entry),
                      )}
                    />
                  ))
                ) : (
                  <div className="empty">
                    No matching tasks. Change your filters to see more.
                  </div>
                )}
              </div>
            </TaskFocusBoundary>
            <footer className="board-footer">
              <span
                id="task-total"
                className={graphActive ? undefined : 'sr-only'}
                role="status"
              >
                {visible.length} {visible.length === 1 ? 'task' : 'tasks'}
                {dates.status && ' so far'}
                {projectCount > 1 ? ` across ${projectCount} projects` : ''}
              </span>
              {graphActive && onlyLinked && (
                <button
                  className="linked-chip"
                  title="Show unlinked tasks too"
                  onClick={() => changeFilters(() => setLinkedOnly(false))}
                >
                  Linked only <X size={12} aria-hidden="true" />
                </button>
              )}
              {graphActive &&
                !shownBoard.autoResolve.showGenerated &&
                !relations.parent.size && (
                  <button
                    className="link-control"
                    onClick={() => setSettingsOpen(true)}
                  >
                    Show Codex-generated chats in settings
                  </button>
                )}
              {!graphActive && (
                <RecentProjects
                  closed={closedProjects}
                  saveClosed={(next) => {
                    preferenceStorage.setItem(
                      'jab-closed-projects',
                      JSON.stringify([...next.values()]),
                    );
                    setClosedProjects(next);
                  }}
                  dismissUndo={(undo) =>
                    setToast((current) =>
                      current?.undo === undo ? null : current,
                    )
                  }
                  instances={board?.instances || []}
                  groups={groups}
                  notify={notify}
                />
              )}
              <button
                className="history-btn"
                id="load-more"
                hidden={!board?.hasMore || !!shown.filters.range}
                disabled={history.busy}
                aria-busy={history.busy || undefined}
                onClick={() => {
                  drag.cancel();
                  void history.load();
                }}
              >
                {history.busy ? (
                  'Loading…'
                ) : (
                  <>
                    <Icon name="clock" />
                    Load previous 7 days
                  </>
                )}
              </button>
              {graphActive && (
                <GraphInfo entries={graphEntries} relations={relations} />
              )}
            </footer>
          </main>
        </div>
      </div>
      {board && (
        <TagManager
          open={managerOpen}
          close={() => setManagerOpen(false)}
          board={board}
          entries={liveEntries}
          viewTag={viewTag}
          lastTag={lastTag}
          remember={setLastTag}
        />
      )}
      <SettingsDialog
        board={board}
        open={settingsOpen}
        initialTab={briefingSettings ? 'briefing' : undefined}
        onClose={() => {
          setSettingsOpen(false);
          setBriefingSettings(false);
        }}
        onSaved={load}
        cardClick={preferences.cardClick}
        theme={preferences.theme}
        hoverActions={preferences.hoverActions}
        soundEnabled={preferences.soundEnabled}
        runtimeIndicator={preferences.runtimeIndicator}
        onPreferencesChange={preferences.onSaved}
        notify={notify}
      />
      <ProjectFinder
        graph={
          graphActive
            ? { groups, choose: (key) => chooseProject(key, false) }
            : undefined
        }
        instances={board?.instances || []}
        open={finderOpen}
        onClose={() => setFinderOpen(false)}
        notify={notify}
      />
      <TaskDetail
        entry={selectedEntry}
        graph={
          selectedEntry
            ? {
                parent: relations.parent.get(selectedEntry.task.id),
                children: relations.children.get(selectedEntry.task.id) ?? [],
                show: showInGraph,
                inspect: openDetails,
              }
            : undefined
        }
        board={board || emptyBoard}
        actions={actions}
        onClose={() => setSelectedTask(null)}
        onEditingChange={editingHandler('detail')}
      />
      <div className="toast" id="toast" role="status" hidden={!toast}>
        <span className="toast-message">
          <Icon name="check" />
          <span id="toast-text">{toast?.message}</span>
        </span>
        <button
          id="toast-action"
          hidden={!toast?.undo}
          onClick={() => {
            const undo = toast?.undo;
            clearTimeout(toastTimer.current);
            setToast(null);
            undo?.();
          }}
        >
          Undo
        </button>
      </div>
    </TagContext.Provider>
  );
  return (
    <AddColumnContext.Provider value={addColumn}>
      <ColumnDialog controls={controls} visible={visible} />
      <ServerOffsetContext.Provider value={serverOffset}>
        {contentView}
      </ServerOffsetContext.Provider>
    </AddColumnContext.Provider>
  );
}
