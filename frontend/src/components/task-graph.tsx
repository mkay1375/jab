import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  GitFork,
  PanelRight,
  Rows3,
  type LucideIcon,
} from 'lucide-react';
import { projectKey, projectLabel } from '../../../public/board-model.js';
import {
  buildTaskGraph,
  graphPage,
  graphPath,
  locateTask,
  refreshSelection,
  type TaskGraphModel,
} from '../lib/task-graph.ts';
import type { BoardSnapshot, TaskEntry } from '../lib/types.ts';
import { StatusView, TaskMarkdown } from './task-shared.tsx';
import { useCamera, type CameraPreferences } from './graph-camera.tsx';
import './task-graph.css';

interface GraphProps extends CameraPreferences {
  entries: TaskEntry[];
  relations: Pick<TaskGraphModel, 'parent' | 'children'>;
  matches: TaskEntry[];
  board: BoardSnapshot;
  located: string | null;
  onlyLinked: boolean;
  includeDescendants: boolean;
  showTime: boolean;
  onProject: (key: string) => void;
  onDetails: (entry: TaskEntry) => void;
  full: boolean;
  setFull: (value: boolean) => void;
}

function Pager({
  name,
  icon: Icon,
  length,
  page,
  size,
  onPage,
}: {
  name: string;
  icon: LucideIcon;
  length: number;
  page: number;
  size: number;
  onPage: (page: number) => void;
}) {
  const first = page * size + 1;
  const last = Math.min(first + size - 1, length);
  return (
    <div className="level">
      <Icon size={15} aria-hidden="true" />
      <h2>{name}</h2>
      {length > size ? (
        <div className="page-buttons">
          <button
            type="button"
            className="icon-btn"
            aria-label={'Previous ' + name.toLowerCase()}
            disabled={!page}
            onClick={() => onPage(page - 1)}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <span>
            {first === last ? first : first + '–' + last} of {length}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={'Next ' + name.toLowerCase()}
            disabled={last >= length}
            onClick={() => onPage(page + 1)}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <span className="total">{length}</span>
      )}
    </div>
  );
}

function Node({
  entry,
  board,
  childCount,
  selected,
  child,
  highlight,
  otherProject,
  style,
  activate,
  inspect,
}: {
  entry: TaskEntry;
  board: BoardSnapshot;
  childCount: number;
  selected: boolean;
  child: boolean;
  highlight: boolean;
  otherProject: boolean;
  style?: CSSProperties;
  activate: () => void;
  inspect: () => void;
}) {
  const { task } = entry;
  const title = task.titlePending ? 'Waiting for a title' : task.title;
  const label = projectLabel(task);
  return (
    <article
      style={style}
      className={[
        'node',
        child ? 'child' : 'parent',
        selected && 'selected',
        highlight && 'located',
      ]
        .filter(Boolean)
        .join(' ')}
      data-id={task.id}
    >
      <button
        type="button"
        className="node-main"
        title={title}
        onClick={activate}
        aria-pressed={child ? undefined : selected}
      >
        <span className="node-top">
          <bdi>
            <TaskMarkdown text={task.title} title pending={task.titlePending} />
          </bdi>
          {childCount > 0 && (
            <span
              className="fork"
              title={
                childCount + ' created ' + (childCount === 1 ? 'task' : 'tasks')
              }
            >
              <GitFork size={13} aria-hidden="true" />
              {childCount}
              <ChevronRight size={12} aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="meta">
          <StatusView board={board} entry={entry} />
          {otherProject && (
            <span className="other-project" title={label}>
              <span className="project-mark" />
              <bdi>{label}</bdi>
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="icon-btn more"
        aria-label={'Details · ' + title}
        title="Task details"
        onClick={inspect}
      >
        <PanelRight size={14} aria-hidden="true" />
      </button>
    </article>
  );
}

function useGraphSize() {
  const frame = useRef<HTMLElement>(null);
  const [box, setBox] = useState({ w: 1000, h: 650 });
  useLayoutEffect(() => {
    const el = frame.current!;
    function measure() {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (w && h)
        setBox((previous) =>
          w === previous.w && h === previous.h ? previous : { w, h },
        );
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { frame, ...box, mobile: box.w < 675, compact: box.h < 570 };
}

// Use the same coordinates for the card positions, connectors and minimap.
function layout(
  w: number,
  h: number,
  nested: boolean,
  compact: boolean,
  rows: number,
  leaves: number,
) {
  const width = Math.max(w, 790),
    height = Math.max(h, nested ? 400 : 365);
  const left = width * (width > 1060 ? 0.048 : 0.033);
  const rootWidth = width * 0.202,
    taskWidth = width * 0.282;
  const gap = (width - 2 * left - rootWidth - 2 * taskWidth) / 2;
  const middle = left + rootWidth + gap,
    right = middle + taskWidth + gap;
  const top = nested ? 98 : 58,
    bottom = 58;
  const room = height - top - bottom;
  const center = top + room / 2;
  const cardHeight = compact ? 75 : 84;
  const spread = (length: number, spacing: number) => (index: number) =>
    center +
    (index - (length - 1) / 2) * Math.min(spacing, room / Math.max(3, length));
  return {
    width,
    height,
    left,
    middle,
    right,
    rootWidth,
    taskWidth,
    gap,
    center,
    cardHeight,
    rowY: spread(rows, 164),
    leafY: spread(leaves, 139),
    scale: Math.min(1, w / width, h / height),
  };
}

function edge(
  from: number,
  y: number,
  to: number,
  endY: number,
  active: boolean,
  key: string,
) {
  const bend = (to - from) * 0.47;
  return (
    <g className={active ? 'on' : undefined} key={key}>
      <path
        d={`M${from} ${y} C${from + bend} ${y} ${to - bend} ${endY} ${to - 6} ${endY}`}
      />
      <path className="head" d={`M${to - 10} ${endY - 3.5} l4 3.5 -4 3.5`} />
    </g>
  );
}

export function TaskGraph(props: GraphProps) {
  const { entries, matches, includeDescendants, relations } = props;
  const graph = useMemo(
    () => buildTaskGraph(entries, matches, includeDescendants, relations),
    [entries, matches, includeDescendants, relations],
  );
  return graph.groups.length ? <GraphCanvas {...props} graph={graph} /> : null;
}

function GraphCanvas({
  graph,
  board,
  located,
  onlyLinked,
  showTime,
  onProject,
  onDetails,
  full,
  setFull,
  wheel,
  setWheel,
}: GraphProps & { graph: TaskGraphModel }) {
  const [selection, setSelection] = useState(() => locateTask(graph, located));
  const current = refreshSelection(graph, selection);
  if (current !== selection) setSelection(current);
  const focus = current.focus;
  const parent = graph.nodes.get(focus)!;
  const source = graph.parent.get(focus);
  const trail = graphPath(graph, parent);
  const key = projectKey(trail[0].task);
  const index = graph.groups.findIndex((group) => group.key === key);
  const group = graph.groups[index];
  const family = source ? graph.branches.get(source.task.id)! : group.roots;
  const kids = graph.branches.get(focus) ?? [];
  const { frame, w, h, mobile, compact } = useGraphSize();
  const size = mobile
    ? 5
    : Math.min(
        6,
        Math.max(
          3,
          Math.floor((h - (source ? 120 : 90)) / (compact ? 88 : 100)),
        ),
      );
  const { page, items: rows } = graphPage(family, focus, size);
  const { page: kidPage, items: leaves } = graphPage(kids, current.child, size);

  const { controls, mapOpen } = useCamera(frame, {
    w,
    h,
    mobile,
    group: key,
    focus,
    page: kidPage,
    full,
    setFull,
    wheel,
    setWheel,
  });

  function select(entry: TaskEntry, child?: TaskEntry) {
    setSelection({ focus: entry.task.id, child: child?.task.id });
  }

  useEffect(() => {
    if (!source) return;
    function back(event: KeyboardEvent) {
      if (
        !event.altKey ||
        event.key !== 'ArrowLeft' ||
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable]')) ||
        document.querySelector(
          'dialog[open],#display-settings[open],#status-trigger[aria-expanded=true],.rail.open,[data-slot=popover-content],[data-slot=dialog-content]',
        )
      )
        return;
      event.preventDefault();
      select(source!, parent);
    }
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [source, parent]);

  const breadcrumbs = source && (
    <nav className="trail" aria-label="Task ancestry">
      <button type="button" onClick={() => select(trail[0], trail[1])}>
        <Folder size={13} aria-hidden="true" />
        <bdi>{group.name}</bdi>
      </button>
      {trail.slice(0, -1).map(({ task }, i) => (
        <span key={task.id}>
          <ChevronRight size={12} aria-hidden="true" />
          <button
            type="button"
            title={task.title}
            onClick={() => select(trail[i], trail[i + 1])}
          >
            <bdi>{task.title}</bdi>
          </button>
        </span>
      ))}
    </nav>
  );
  const projectHeader = source ? (
    <div className="level">
      <ArrowLeft size={15} aria-hidden="true" />
      <h2>Created by</h2>
    </div>
  ) : (
    <Pager
      name="Project"
      icon={Folder}
      length={graph.groups.length}
      page={index}
      size={1}
      onPage={(i) => select(graph.groups[i].roots[0])}
    />
  );
  const taskHeader = (
    <Pager
      name={onlyLinked && !source ? 'Parent tasks' : 'Tasks'}
      icon={Rows3}
      length={family.length}
      page={page}
      size={size}
      onPage={(p) => select(family[p * size])}
    />
  );
  const kidHeader = (
    <Pager
      name="Created tasks"
      icon={GitFork}
      length={kids.length}
      page={kidPage}
      size={size}
      onPage={(p) => select(parent, kids[p * size])}
    />
  );
  const root = source ? (
    <button
      type="button"
      className="root-card ancestor"
      title={'Back to ' + source.task.title}
      onClick={() => select(source, parent)}
    >
      <span className="ancestor-label">
        <ArrowLeft size={14} aria-hidden="true" />
        Back to parent
      </span>
      <bdi>{source.task.title}</bdi>
    </button>
  ) : (
    <button
      type="button"
      className="root-card"
      onClick={() => onProject(key)}
      title={'Show project · ' + group.name}
    >
      <span className="folder-symbol">
        <FolderOpen size={22} aria-hidden="true" />
      </span>
      <span className="root-info">
        <bdi>{group.name}</bdi>
        <small>
          {group.count} {group.count === 1 ? 'task' : 'tasks'}
        </small>
      </span>
    </button>
  );

  const makeNode = (
    entry: TaskEntry,
    child: boolean,
    style?: CSSProperties,
  ) => {
    const id = entry.task.id;
    const selected = id === focus;
    const inspect = () => onDetails(entry);
    return (
      <Node
        key={id}
        entry={entry}
        board={board}
        childCount={graph.children.get(id)?.length ?? 0}
        selected={selected}
        child={child}
        highlight={!!current.highlight && id === current.child}
        otherProject={
          projectKey(entry.task) !== projectKey(source?.task ?? trail[0].task)
        }
        style={style}
        activate={
          selected || (child && !graph.branches.has(id))
            ? inspect
            : () => select(entry)
        }
        inspect={inspect}
      />
    );
  };
  const empty = (
    <div className="no-children">
      <GitFork size={19} aria-hidden="true" />
      <span>
        {graph.children.has(focus)
          ? 'No matching children'
          : 'No tasks created'}
      </span>
      <button type="button" onClick={() => onDetails(parent)}>
        View task details
      </button>
    </div>
  );

  const {
    width,
    height,
    left,
    middle,
    right,
    rootWidth,
    taskWidth,
    gap,
    center,
    cardHeight,
    rowY,
    leafY,
    scale,
  } = layout(w, h, !!source, compact, rows.length, leaves.length);
  const activeY = rowY(rows.findIndex((entry) => entry.task.id === focus));
  const links = (
    <>
      {rows.map(({ task }, i) =>
        edge(
          left + rootWidth,
          center,
          middle,
          rowY(i),
          task.id === focus,
          task.id,
        ),
      )}
      {leaves.map(({ task }, i) =>
        edge(middle + taskWidth, activeY, right, leafY(i), true, task.id),
      )}
    </>
  );
  return (
    <section
      ref={frame}
      className={[
        'task-graph',
        mobile && 'small',
        compact && 'compact',
        !showTime && 'hide-time',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label="Task graph"
      tabIndex={0}
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowDown ArrowUp 0 1 F M"
    >
      {mobile ? (
        <div className="mobile-tree">
          {breadcrumbs}
          {projectHeader}
          {root}
          {taskHeader}
          {rows.map((entry) => (
            <div className="twig" key={entry.task.id}>
              {makeNode(entry, false)}
              {entry.task.id === focus && (
                <div className="offspring">
                  {kidHeader}
                  {leaves.length
                    ? leaves.map((leaf) => makeNode(leaf, true))
                    : empty}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <>
          <div
            className="fixed-head"
            style={{ width, transform: `translateX(-50%) scale(${scale})` }}
          >
            {breadcrumbs}
            <div
              className="levels"
              style={{
                left,
                width: width - 2 * left,
                gridTemplateColumns: `${rootWidth}px repeat(2, ${taskWidth}px)`,
                columnGap: gap,
              }}
            >
              {projectHeader}
              {taskHeader}
              {kidHeader}
            </div>
          </div>
          <div className="scene" style={{ width, height }}>
            <svg
              className="edges"
              aria-hidden="true"
              width={width}
              height={height}
            >
              {links}
              <circle
                className="port"
                cx={left + rootWidth}
                cy={center}
                r="4.25"
              />
              {!!leaves.length && (
                <circle
                  className="port"
                  cx={middle + taskWidth}
                  cy={activeY}
                  r="4.25"
                />
              )}
            </svg>
            <div
              className="origin"
              style={{ left, top: center, width: rootWidth }}
            >
              {root}
            </div>
            {rows.map((entry, i) =>
              makeNode(entry, false, {
                left: middle,
                top: rowY(i),
                width: taskWidth,
                height: cardHeight,
              }),
            )}
            {leaves.map((entry, i) =>
              makeNode(entry, true, {
                left: right,
                top: leafY(i),
                width: taskWidth,
                height: cardHeight,
              }),
            )}
            {!leaves.length && (
              <div
                className="empty-holder"
                style={{ left: right, top: center, width: taskWidth }}
              >
                {empty}
              </div>
            )}
          </div>
          {mapOpen && (
            <div
              className="overview"
              title="Click or drag to move around the graph"
            >
              <svg
                viewBox={`0 0 ${width} ${height}`}
                role="img"
                aria-label="Graph overview"
              >
                {links}
                <rect
                  x={left}
                  y={center - cardHeight / 2}
                  width={rootWidth}
                  height={cardHeight}
                  rx={15}
                  className="map-project"
                />
                {rows.map(({ task }, i) => (
                  <rect
                    key={task.id}
                    x={middle}
                    y={rowY(i) - cardHeight / 2}
                    width={taskWidth}
                    height={cardHeight}
                    rx={15}
                    className={task.id === focus ? 'map-focus' : undefined}
                  />
                ))}
                {leaves.map(({ task }, i) => (
                  <rect
                    key={task.id}
                    x={right}
                    y={leafY(i) - cardHeight / 2}
                    width={taskWidth}
                    height={cardHeight}
                    rx={15}
                  />
                ))}
                <rect
                  className="map-window"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
          )}
        </>
      )}
      {controls}
    </section>
  );
}
