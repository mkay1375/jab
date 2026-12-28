import { projectKey, projectLabel } from '../../../public/board-model.js';
import type { TaskEntry } from './types.ts';

function append<T>(map: Map<string, T[]>, key: string, value: T) {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

// A creation edge is independent of the attached-chat hierarchy. Only link
// entries already present in the same profile and execution environment.
export function graphRelations(entries: TaskEntry[]) {
  const byId = new Map(entries.map((entry) => [entry.task.id, entry]));
  const parent = new Map<string, TaskEntry>();
  for (const { task } of entries) {
    const creator = task.createdByTaskId && byId.get(task.createdByTaskId);
    if (
      creator &&
      creator.task.instanceId === task.instanceId &&
      (creator.task.environmentId || 'local') ===
        (task.environmentId || 'local')
    )
      parent.set(task.id, creator);
  }

  // Reject all edges in a cycle, independent of discovery order. Iterative
  // traversal also keeps very long valid creation chains safe to display.
  const visited = new Set<string>();
  for (const start of parent.keys()) {
    if (visited.has(start)) continue;
    const path = new Set<string>();
    let id = start;
    while (parent.has(id) && !visited.has(id)) {
      visited.add(id);
      path.add(id);
      id = parent.get(id)!.task.id;
    }
    while (path.has(id) && parent.has(id)) {
      const next = parent.get(id)!.task.id;
      parent.delete(id);
      id = next;
    }
  }

  const children = new Map<string, TaskEntry[]>();
  for (const [id, creator] of parent)
    append(children, creator.task.id, byId.get(id)!);
  return { parent, children };
}

export function buildTaskGraph(
  entries: TaskEntry[],
  matches: TaskEntry[],
  includeDescendants: boolean,
  { parent, children } = graphRelations(entries),
) {
  const visible = new Set<string>();
  const matching = new Set(matches.map(({ task }) => task.id));
  for (let entry of matches) {
    while (entry && !visible.has(entry.task.id)) {
      visible.add(entry.task.id);
      const creator = parent.get(entry.task.id);
      if (!creator) break;
      entry = creator;
    }
  }
  if (includeDescendants) {
    // Traverse from hits, not their ancestors. Searching for one child should
    // not pull in unrelated siblings or hide work created in other projects.
    const queue = [...matching];
    const expanded = new Set(matching);
    for (const id of queue) {
      for (const { task } of children.get(id) ?? []) {
        if (expanded.has(task.id)) continue;
        expanded.add(task.id);
        queue.push(task.id);
        visible.add(task.id);
      }
    }
  }

  const totals = new Map<string, number>();
  const nodes = new Map<string, TaskEntry>();
  const branches = new Map<string, TaskEntry[]>();
  const projects = new Map<string, TaskEntry[]>();
  const include = (entry: TaskEntry) => {
    const { task } = entry;
    nodes.set(task.id, entry);
    const creator = parent.get(task.id);
    if (creator) append(branches, creator.task.id, entry);
    else append(projects, projectKey(task), entry);
  };
  // Preserve the board's sort order, adding contextual nodes after matches.
  matches.forEach(include);
  for (const entry of entries) {
    const key = projectKey(entry.task);
    totals.set(key, (totals.get(key) ?? 0) + 1);
    if (visible.has(entry.task.id) && !matching.has(entry.task.id))
      include(entry);
  }

  const hasChildren = ({ task }: TaskEntry) => branches.has(task.id);
  const groups = Array.from(projects, ([key, roots]) => {
    const creators = roots.filter(hasChildren);
    return {
      key,
      name: projectLabel(roots[0].task),
      count: totals.get(key) ?? roots.length,
      creators: creators.length,
      roots: creators.concat(roots.filter((entry) => !hasChildren(entry))),
    };
  }).sort((a, b) => b.creators - a.creators);

  return { groups, parent, children, branches, nodes, matching };
}

export type TaskGraphModel = ReturnType<typeof buildTaskGraph>;

export const overviewPageSize = 1000;

export function projectOverview(graph: TaskGraphModel, page = 0) {
  // Page in board order before grouping so a large project can span pages.
  const start = page * overviewPageSize;
  const ids = new Set(
    [...graph.matching].slice(start, start + overviewPageSize),
  );
  const projects = new Map<
    string,
    {
      key: string;
      name: string;
      count: number;
      creators: number;
      rows: { entry: TaskEntry; child?: TaskEntry }[];
    }
  >();
  // Pair a creator with one local leaf. Further siblings and nested
  // creators get their own rows, even when their parent is on another page.
  const paired = new Map<string, TaskEntry>();
  for (const id of ids) {
    const creator = graph.parent.get(id)?.task;
    if (
      !creator ||
      !ids.has(creator.id) ||
      paired.has(creator.id) ||
      graph.branches.has(id)
    )
      continue;
    const entry = graph.nodes.get(id)!;
    if (projectKey(entry.task) === projectKey(creator))
      paired.set(creator.id, entry);
  }
  const leaves = new Set(paired.values());
  for (const id of ids) {
    const entry = graph.nodes.get(id)!;
    const key = projectKey(entry.task);
    let group = projects.get(key);
    if (!group) {
      group = {
        key,
        name: projectLabel(entry.task),
        count: 0,
        creators: 0,
        rows: [],
      };
      projects.set(key, group);
    }
    group.count++;
    if (leaves.has(entry)) continue;
    if (graph.branches.has(id)) group.creators++;
    group.rows.push({ entry, child: paired.get(id) });
  }
  return [...projects.values()].sort((a, b) => b.creators - a.creators);
}

export interface GraphSelection {
  focus: string;
  child?: string;
  highlight?: boolean;
}

// Reveal a leaf on its creator's page. Keep IDs rather than page numbers or
// array indices, which can change on each board revision or window resize.
export function locateTask(
  model: TaskGraphModel,
  id: string | null,
): GraphSelection {
  const found = id && model.nodes.get(id);
  const root = model.groups[0].roots[0];
  const entry =
    found ||
    (model.matching.has(root.task.id)
      ? root
      : (model.nodes.values().next().value ?? root));
  const key = entry.task.id;
  const creator = model.parent.get(key);
  if (creator && !model.branches.has(key))
    return { focus: creator.task.id, child: key, highlight: true };
  return { focus: key };
}

// Keep a highlighted search result visible even if a refresh discovers a new
// creator. A regular page anchor only applies while it belongs to this task.
export function refreshSelection(
  model: TaskGraphModel,
  selection: GraphSelection,
): GraphSelection {
  const { focus, child, highlight } = selection;
  if (
    child &&
    model.parent.get(child)?.task.id !== focus &&
    highlight &&
    model.nodes.has(child)
  )
    return locateTask(model, child);
  if (!model.nodes.has(focus)) return locateTask(model, child ?? null);
  if (
    child &&
    (!model.nodes.has(child) || model.parent.get(child)?.task.id !== focus)
  )
    return { focus };
  return selection;
}

export function graphPath(model: TaskGraphModel, entry: TaskEntry) {
  const path = [entry];
  let creator = model.parent.get(entry.task.id);
  while (creator) {
    path.push(creator);
    creator = model.parent.get(creator.task.id);
  }
  return path.reverse();
}

export function graphPage(
  entries: TaskEntry[],
  id: string | undefined,
  size: number,
) {
  const index = id ? entries.findIndex(({ task }) => task.id === id) : 0;
  const page = Math.floor(Math.max(0, index) / size);
  return { page, items: entries.slice(page * size, (page + 1) * size) };
}
