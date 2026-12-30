import { projectKey, projectLabel } from '../../../public/board-model.js';
import type { BoardSnapshot, TaskEntry } from './types.ts';

interface TodoFilters {
  instance: string;
  environment?: string;
  harness?: string;
  project: string;
  search: string;
}

// A chat can use a repository as its project key, while a saved Todo
// only knows the destination folder and instance.
export function filterTodos(
  board: BoardSnapshot,
  filters: TodoFilters,
  entries: TaskEntry[],
) {
  const query = filters.search.trim().toLocaleLowerCase();
  const folders = new Set<string>();
  for (const { task } of entries) {
    if (!filters.project || projectKey(task) !== filters.project) continue;
    for (const cwd of [task.cwd, task.projectFolder, task.mainProjectFolder]) {
      if (cwd)
        folders.add(projectKey({ cwd, environmentId: task.environmentId }));
    }
  }
  return (board.drafts ?? [])
    .map((draft) => {
      const distro = board.instances.find(
        (i) => i.id === draft.instanceId,
      )?.distro;
      return distro ? { ...draft, environmentId: 'wsl:' + distro } : draft;
    })
    .filter((draft) => {
      if (filters.harness && filters.harness !== 'codex') return false;
      if (
        filters.environment &&
        filters.environment !== (draft.environmentId || 'local')
      )
        return false;
      if (filters.instance && draft.instanceId !== filters.instance)
        return false;
      if (
        filters.project &&
        !folders.has(projectKey(draft)) &&
        projectKey(draft) !== filters.project
      )
        return false;
      return (
        !query ||
        [
          draft.title || draft.preview,
          draft.note,
          draft.cwd,
          projectLabel(draft),
        ]
          .join(' ')
          .toLocaleLowerCase()
          .includes(query)
      );
    })
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
}
