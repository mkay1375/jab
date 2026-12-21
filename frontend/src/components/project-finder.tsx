import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { request, post } from '../lib/api.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type { Instance } from '../lib/types.ts';

interface SavedProject {
  lastUsed: number;
  name: string;
  path: string;
  projectOpenUrl: string;
  terminal: boolean;
  instanceId: string;
  instanceName: string;
}
function compareProjects(a: SavedProject, b: SavedProject) {
  return (
    b.lastUsed - a.lastUsed ||
    a.name.localeCompare(b.name) ||
    a.instanceName.localeCompare(b.instanceName) ||
    a.path.localeCompare(b.path)
  );
}
interface ProjectFinderProps {
  instances: Instance[];
  open: boolean;
  onClose: () => void;
  notify?: (message: string) => void;
}

export function ProjectFinder({
  instances,
  open,
  onClose,
  notify,
}: ProjectFinderProps) {
  const label = (row: Instance) =>
    row.distro ? 'WSL · ' + row.distro + ' · ' + row.name : row.name;
  const dialog = useNativeDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const cache = useRef(
    new Map<string, { projects: SavedProject[]; time: number }>(),
  );
  const sequence = useRef(0);
  const current = useRef({ instances, open });
  current.current = { instances, open };
  const controllers = useRef<AbortController[]>([]);
  const opening = useRef(new Set<string>());
  const [projects, setProjects] = useState<SavedProject[]>([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('');
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const enabled = instances.filter((instance) => instance.enabled);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const found = projects.filter(
    (project) =>
      (!scope || project.instanceId === scope) &&
      terms.every((term) =>
        `${project.name} ${project.path} ${project.instanceName}`
          .toLocaleLowerCase()
          .includes(term),
      ),
  );
  const active = found.length ? Math.min(selected, found.length - 1) : 0;
  async function load(force = false) {
    const run = ++sequence.current;
    controllers.current.forEach((controller) => controller.abort());
    controllers.current = [];
    const choices = current.current.instances.filter(
      (instance) => instance.enabled,
    );
    setScope((previous) =>
      choices.some((instance) => instance.id === previous) ? previous : '',
    );
    setProjects(
      choices
        .flatMap((instance) => cache.current.get(instance.id)?.projects || [])
        .sort(compareProjects),
    );
    setSelected(0);
    setStatus(
      choices.length
        ? 'Loading projects…'
        : 'Enable a Codex instance in Board settings to find its projects.',
    );
    const settled = await Promise.allSettled(
      choices.map(async (instance) => {
        let entry = cache.current.get(instance.id);
        if (force || !entry || Date.now() - entry.time > 60000) {
          const controller = new AbortController();
          controllers.current.push(controller);
          const catalog = await request<
            Array<{
              name: string;
              path: string;
              projectOpenUrl?: string;
              environmentId?: string;
              lastUsed?: number | null;
            }>
          >(`/api/projects?instanceId=${encodeURIComponent(instance.id)}`, {
            signal: controller.signal,
          });
          const seen = new Set<string>();
          const values = catalog
            .filter((project) => {
              if (
                (!project.projectOpenUrl && !project.environmentId) ||
                seen.has(project.path)
              )
                return false;
              seen.add(project.path);
              return true;
            })
            .map((project) => ({
              name: project.name,
              lastUsed: project.lastUsed ?? 0,
              path: project.path,
              projectOpenUrl:
                project.projectOpenUrl ||
                JSON.stringify([instance.id, project.path]),
              terminal: !project.projectOpenUrl,
              instanceId: instance.id,
              instanceName: label(instance),
            }));
          entry = { projects: values, time: Date.now() };
          if (run === sequence.current && current.current.open)
            cache.current.set(instance.id, entry);
        }
        return entry.projects;
      }),
    );
    if (run !== sequence.current || !current.current.open) return;
    setProjects(
      settled
        .flatMap((result, index) =>
          result.status === 'fulfilled'
            ? result.value
            : cache.current.get(choices[index].id)?.projects || [],
        )
        .sort(compareProjects),
    );
    const failed = settled.flatMap((result, index) =>
      result.status === 'rejected' ? [label(choices[index])] : [],
    );
    setStatus(
      failed.length
        ? `Could not refresh ${failed.join(', ')}. Showing available projects. Try Refresh.`
        : choices.length
          ? settled.some(
              (result) =>
                result.status === 'fulfilled' &&
                result.value.some((p) => p.terminal),
            )
            ? 'Projects without a Codex link open in a terminal in their own environment.'
            : 'Click a project to start a new conversation in Codex.'
          : 'Enable a Codex instance in Board settings to find its projects.',
    );
    setSelected(0);
  }
  useEffect(() => {
    if (open) {
      setQuery('');
      setScope('');
      input.current?.focus();
      void load();
    } else {
      ++sequence.current;
      controllers.current.forEach((controller) => controller.abort());
    }
    return () => {
      ++sequence.current;
      controllers.current.forEach((controller) => controller.abort());
    };
  }, [open]);
  useEffect(() => {
    if (open)
      document
        .getElementById(`saved-project-${active}`)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open, projects, query, scope]);
  async function openProject(
    event: MouseEvent<HTMLAnchorElement>,
    project: SavedProject,
  ) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    if (opening.current.has(project.projectOpenUrl)) return;
    opening.current.add(project.projectOpenUrl);
    setBusy(project.projectOpenUrl);
    try {
      if (project.terminal)
        await request(
          '/api/project-terminal?instanceId=' +
            encodeURIComponent(project.instanceId),
          post({ path: project.path }),
        );
      else
        await request('/api/open-codex', post({ url: project.projectOpenUrl }));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not open Codex.';
      setStatus(message);
      notify?.(message);
    } finally {
      opening.current.delete(project.projectOpenUrl);
      setBusy(null);
    }
  }
  return (
    <dialog
      id="project-finder"
      aria-labelledby="project-finder-title"
      aria-describedby="project-finder-description"
      {...dialog}
    >
      <div className="dialog-head">
        <h2 id="project-finder-title">Go to project</h2>
        <Button
          variant="icon"
          id="close-project-finder"
          aria-label="Close project search"
          onClick={onClose}
        >
          <Icon name="close" />
        </Button>
      </div>
      <div className="project-finder-body">
        <p id="project-finder-description">
          Find saved projects and folders from Codex settings and past chats.
        </p>
        <label className="project-finder-search">
          <Icon name="search" />
          <input
            ref={input}
            id="project-query"
            aria-label="Search all projects"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls="project-results"
            aria-activedescendant={
              found.length ? `saved-project-${active}` : undefined
            }
            placeholder="Search by project name or folder…"
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (found.length)
                  setSelected(
                    (active +
                      (event.key === 'ArrowDown' ? 1 : found.length - 1)) %
                      found.length,
                  );
              } else if (event.key === 'Enter') {
                event.preventDefault();
                document.getElementById(`saved-project-${active}`)?.click();
              }
            }}
          />
        </label>
        <div className="project-finder-scope">
          <span id="project-count" role="status">
            {found.length} {found.length === 1 ? 'project' : 'projects'}
          </span>
          <select
            id="project-instance"
            aria-label="Codex instance"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value);
              setSelected(0);
            }}
          >
            <option value="">All instances</option>
            {enabled.map((instance) => (
              <option value={instance.id} key={instance.id}>
                {label(instance)}
              </option>
            ))}
          </select>
          <Button id="refresh-projects" onClick={() => void load(true)}>
            Refresh
          </Button>
        </div>
        <p id="project-status" role="status">
          {status}
        </p>
      </div>
      <div id="project-results" role="listbox" aria-label="Codex projects">
        {found.map((project, index) => (
          <a
            key={`${project.instanceId}:${project.path}`}
            id={`saved-project-${index}`}
            className={`saved-project${index === active ? ' selected' : ''}`}
            role="option"
            aria-selected={index === active}
            href={
              project.terminal
                ? undefined
                : `/open-codex#${new URLSearchParams({ chat: project.projectOpenUrl })}`
            }
            target="_blank"
            rel="noopener noreferrer"
            title={
              project.terminal
                ? 'Open terminal in ' + project.path
                : `New conversation in ${project.name} · ${project.instanceName} · ${project.path}`
            }
            aria-busy={busy === project.projectOpenUrl || undefined}
            onClick={(event) => void openProject(event, project)}
          >
            <Icon name="folder" />
            <span className="saved-project-text">
              <strong>{project.name}</strong>
              <small>{project.path}</small>
            </span>
            <span className="saved-project-instance">
              {project.instanceName}
            </span>
            <Icon name="open" />
          </a>
        ))}
        {!found.length && (
          <p className="project-finder-empty">
            {projects.length
              ? 'No matching projects. Try another name, folder, or instance.'
              : 'No projects available. Add a project in Codex, then refresh.'}
          </p>
        )}
      </div>
      <div className="project-finder-footer">
        ↑ ↓ Select · Enter Open · Esc Close
      </div>
    </dialog>
  );
}
