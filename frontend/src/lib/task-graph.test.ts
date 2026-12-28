import { describe, expect, it } from 'vitest';
import {
  buildTaskGraph,
  graphPage,
  graphPath,
  graphRelations,
  locateTask,
  projectOverview,
  refreshSelection,
} from './task-graph.ts';
import type { Task, TaskEntry } from './types.ts';

function entry(
  id: string,
  createdByTaskId?: string,
  options: Partial<Task> = {},
): TaskEntry {
  return {
    kind: 'chat',
    lane: 'open',
    task: {
      id,
      title: id,
      createdByTaskId,
      instanceId: 'work',
      project: 'atlas',
      ...options,
    },
    status: { kind: 'complete', label: 'Turn completed', icon: 'check' },
  };
}

describe('task creation graph', () => {
  it('only links available creators in the same profile and environment', () => {
    const root = entry('root');
    const child = entry('child', 'root', { environmentId: 'local' });
    const { parent, children } = graphRelations([
      root,
      child,
      entry('orphan', 'unavailable'),
      entry('attached', undefined, { attachedParentId: 'root' }),
      entry('agent', undefined, { codexGenerated: true }),
      entry('other-profile', 'root', { instanceId: 'personal' }),
      entry('other-environment', 'root', { environmentId: 'wsl:example' }),
    ]);
    expect(parent).toEqual(new Map([['child', root]]));
    expect(children).toEqual(new Map([['root', [child]]]));
  });

  it('removes all cyclic links without losing valid branches attached to them', () => {
    const a = entry('a', 'b');
    const child = entry('child', 'a');
    const all = [
      child,
      a,
      entry('b', 'c'),
      entry('c', 'a'),
      entry('self', 'self'),
    ];
    for (const entries of [all, [...all].reverse()]) {
      const graph = buildTaskGraph(entries, entries, false);
      expect(graph.parent).toEqual(new Map([['child', a]]));
      expect(graphPath(graph, child)).toEqual([a, child]);
    }
  });

  it('keeps ancestors and optional cross-project descendants without adding siblings', () => {
    const root = entry('root');
    const sibling = entry('sibling', 'root');
    const hit = entry('hit', 'root', { project: 'docs' });
    const leaf = entry('leaf', 'hit', { project: 'ui' });
    const all = [root, hit, leaf, sibling];
    const branch = buildTaskGraph(all, [hit], true);
    expect(branch.groups).toMatchObject([
      { key: 'atlas', count: 2, roots: [root] },
    ]);
    expect(branch.branches.get('root')).toEqual([hit]);
    expect(branch.branches.get('hit')).toEqual([leaf]);
    expect(graphPath(branch, leaf)).toEqual([root, hit, leaf]);
    expect(locateTask(branch, null).focus).toBe('hit');
    const filtered = buildTaskGraph(all, [hit], false);
    expect(filtered.branches.has('hit')).toBe(false);
    expect(filtered.nodes.has('sibling')).toBe(false);
    expect(locateTask(filtered, null)).toMatchObject({
      focus: 'root',
      child: 'hit',
    });
  });

  it('includes standalone and receiving projects once, without adding filtered ancestors', () => {
    const parent = entry('parent');
    const remote = entry('remote', 'parent', { project: 'api' });
    const local = entry('local', 'parent');
    const only = entry('standalone', undefined, { project: 'notes' });
    const entries = [parent, remote, local, only];
    const groups = projectOverview(buildTaskGraph(entries, entries, true));
    expect(groups).toEqual([
      {
        key: 'atlas',
        name: 'Atlas',
        count: 2,
        creators: 1,
        rows: [{ entry: parent, child: local }],
      },
      {
        key: 'api',
        name: 'API',
        count: 1,
        creators: 0,
        rows: [{ entry: remote }],
      },
      {
        key: 'notes',
        name: 'Notes',
        count: 1,
        creators: 0,
        rows: [{ entry: only }],
      },
    ]);
    const results = projectOverview(
      buildTaskGraph(entries, [remote, only], true),
    );
    expect(results.map((p) => p.key)).toEqual(['api', 'notes']);
  });

  it('shows each match once across pages, including nested and separated siblings', () => {
    const tasks = [
      entry('child', 'root'),
      entry('root'),
      entry('a', 'child'),
      entry('b', 'child'),
      ...Array.from({ length: 996 }, (_, i) => entry(String(i))),
      entry('last', 'root'),
    ];
    const graph = buildTaskGraph(tasks, tasks, true);
    const ids = (page: number) =>
      projectOverview(graph, page).flatMap((group) =>
        group.rows.flatMap(({ entry, child }) =>
          child ? [entry.task.id, child.task.id] : [entry.task.id],
        ),
      );
    expect(ids(0).sort()).toEqual(
      tasks
        .slice(0, 1000)
        .map((e) => e.task.id)
        .sort(),
    );
    expect(ids(1)).toEqual(['last']);
  });

  it('keeps a located task visible across new or missing creation links', () => {
    const next = [entry('parent'), entry('new'), entry('child', 'new')];
    const live = buildTaskGraph(next, next, false);
    const selection = { focus: 'parent', child: 'child' };
    expect(refreshSelection(live, { ...selection, highlight: true })).toEqual({
      focus: 'new',
      child: 'child',
      highlight: true,
    });
    expect(refreshSelection(live, selection)).toEqual({ focus: 'parent' });
    expect(refreshSelection(live, { focus: 'gone' })).toEqual({ focus: 'new' });
  });

  it('groups by project identity, honors input order and follows a moved task through refresh', () => {
    const root = entry('root', undefined, {
      projectFolder: '/workspace/atlas',
    });
    const other = entry('other', undefined, {
      projectFolder: '/workspace/second/atlas',
    });
    const first = entry('first', 'root'),
      second = entry('second', 'root');
    const all = [other, root, first, second];
    const graph = buildTaskGraph(all, [other, root, second, first], false);
    expect(graph.groups.map((group) => group.key)).toEqual([
      '/workspace/atlas',
      '/workspace/second/atlas',
    ]);
    const selection = locateTask(graph, 'first');
    expect(graphPage(graph.branches.get('root')!, selection.child, 1)).toEqual({
      page: 1,
      items: [first],
    });
    const updated = entry('first', 'root', { title: 'Updated summary' });
    const next = [root, updated, second];
    const live = buildTaskGraph(next, next, false);
    expect(graphPage(live.branches.get('root')!, selection.child, 1)).toEqual({
      page: 0,
      items: [updated],
    });
    expect(
      locateTask(buildTaskGraph([updated], [updated], false), selection.focus),
    ).toEqual({ focus: 'first' });
    expect(graphPage([second], selection.child, 5)).toEqual({
      page: 0,
      items: [second],
    });
  });
});
