import type { BoardSnapshot, Task } from '../src/lib/types.ts';

export function graphFixture(board: BoardSnapshot) {
  const tasks: Task[] = [];
  function add(
    id: string,
    title: string,
    creator?: string,
    project = 'atlas-web',
    status = 'Last turn completed',
  ) {
    const folder = '/workspace/' + project;
    const age = (tasks.length + 1) * 120;
    const at = Math.floor(board.serverNow / 1000) - age;
    tasks.push({
      ...board.tasks[1],
      id,
      threadId: id,
      title,
      project,
      createdByTaskId: creator,
      codexGenerated: !!creator,
      projectFolder: folder,
      mainProjectFolder: folder,
      cwd: folder,
      codexStatus: status,
      createdAt: at,
      updatedAt: at,
      statusChangedAt: at,
      openUrl: 'codex://threads/' + id,
      ...(status === 'Codex running'
        ? { turn: { id: 'turn-' + id, startedAt: at * 1000 } }
        : {}),
    });
  }
  add(
    'search',
    'Build the search experience',
    undefined,
    'atlas-web',
    'Codex running',
  );
  add(
    'facets',
    'Add filters to search results',
    'search',
    'atlas-web',
    'Waiting for input',
  );
  add(
    'suggest',
    'Rank autocomplete suggestions',
    'search',
    'search-api',
    'Codex running',
  );
  add('palette', 'Design the command palette', 'search', 'design-system');
  add('shortcuts', 'Support keyboard navigation', 'search');
  add('empty', 'Write empty state copy', 'search');
  add('history', 'Restore recent searches', 'search');
  add('analytics', 'Measure search latency', 'search');
  add('dates', 'Support a custom date range', 'facets');
  add('reset', 'Clear all active filters', 'facets');
  add('launch', 'Prepare the release checklist');
  add('smoke', 'Run the release smoke test', 'launch');
  add(
    'profile',
    'Update account preferences',
    undefined,
    'atlas-web',
    'Waiting for approval',
  );
  add('locale', 'Support regional number formats', 'profile');
  add('docs', 'Publish the onboarding guide');
  add('tour', 'Add a welcome tour', 'docs');
  add('safety', 'Review workspace permissions');
  add('roles', 'Check role inheritance', 'safety');
  add('icons', 'Refresh the icon library', undefined, 'design-system');
  add('spacing', 'Normalize icon padding', 'icons', 'design-system');
  add('plain', 'Review the help menu');
  return { tasks, autoResolve: { ...board.autoResolve, showGenerated: true } };
}
