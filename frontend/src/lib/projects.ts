import { request } from './api.ts';
import type { Instance } from './types.ts';

interface CatalogProject {
  name: string;
  path: string;
  projectOpenUrl?: string;
  environmentId?: string;
  lastUsed?: number | null;
}

export function instanceLabel(row: Instance) {
  return row.distro ? 'WSL · ' + row.distro + ' · ' + row.name : row.name;
}

export async function readProjects(instanceId: string, signal: AbortSignal) {
  const catalog = await request<CatalogProject[]>(
    '/api/projects?instanceId=' + encodeURIComponent(instanceId),
    { signal },
  );
  const seen = new Set<string>();
  return catalog
    .filter((project) => {
      if (
        (!project.projectOpenUrl && !project.environmentId) ||
        seen.has(project.path)
      )
        return false;
      seen.add(project.path);
      return true;
    })
    .sort(
      (a, b) =>
        (b.lastUsed ?? 0) - (a.lastUsed ?? 0) ||
        a.name.localeCompare(b.name) ||
        a.path.localeCompare(b.path),
    );
}
