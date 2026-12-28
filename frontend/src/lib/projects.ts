import { post, request } from './api.ts';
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

export type ProjectIdentity = [
  instanceId: string,
  environmentId: string,
  path: string,
];

export async function readSavedProjects(
  instance: Instance,
  signal: AbortSignal,
) {
  const catalog = await readProjects(instance.id, signal);
  return catalog.map((project) => {
    const identity: ProjectIdentity = [
      instance.id,
      project.environmentId ?? 'local',
      project.path,
    ];
    return {
      ...project,
      identity,
      key: JSON.stringify(identity),
      lastUsed: project.lastUsed ?? 0,
      instanceId: instance.id,
      instanceName: instanceLabel(instance),
    };
  });
}

export type SavedProject = Awaited<
  ReturnType<typeof readSavedProjects>
>[number];

export function compareProjects(a: SavedProject, b: SavedProject) {
  return (
    b.lastUsed - a.lastUsed ||
    a.name.localeCompare(b.name) ||
    a.instanceName.localeCompare(b.instanceName) ||
    a.path.localeCompare(b.path)
  );
}

export async function openSavedProject(project: SavedProject) {
  if (project.projectOpenUrl)
    await request('/api/open-codex', post({ url: project.projectOpenUrl }));
  else
    await request(
      '/api/project-terminal?instanceId=' +
        encodeURIComponent(project.instanceId),
      post({ path: project.path }),
    );
}
