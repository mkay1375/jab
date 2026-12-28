import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { request, post } from '../lib/api.ts';
import { instanceLabel as label, readProjects } from '../lib/projects.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type { Instance, TaskEntry } from '../lib/types.ts';

const loadingProjects = 'Loading projects…';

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
  graph?: {
    groups: { key: string; name: string; entries: TaskEntry[] }[];
    choose: (key: string) => void;
  };
  instances: Instance[];
  open: boolean;
  onClose: () => void;
  notify?: (message: string) => void;
}

export function ProjectFinder({
  graph,
  instances,
  open,
  onClose,
  notify,
}: ProjectFinderProps) {
  const dialog = useNativeDialog(open, onClose);
  const input = useRef<HTMLInputElement>(null);
  const cache = useRef(new Map<string, SavedProject[]>());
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
  const matches = graph?.groups.filter(({ name, key }) =>
    terms.every((term) =>
      (name + ' ' + key).toLocaleLowerCase().includes(term),
    ),
  );
  const count = matches?.length ?? found.length;
  const active = count ? Math.min(selected, count - 1) : 0;
  async function load() {
    const run = ++sequence.current;
    controllers.current.forEach((controller) => controller.abort());
    controllers.current = [];
    const choices = current.current.instances.filter(
      (instance) => instance.enabled,
    );
    setScope((previous) =>
      choices.some((instance) => instance.id === previous) ? previous : '',
    );
    setProjects([]);
    setSelected(0);
    setStatus(
      choices.length
        ? loadingProjects
        : 'Enable a Codex instance in Board settings to find its projects.',
    );
    const settled = await Promise.allSettled(
      choices.map(async (instance) => {
        const controller = new AbortController();
        controllers.current.push(controller);
        const catalog = await readProjects(instance.id, controller.signal);
        const values = catalog.map((project) => ({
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
        if (run === sequence.current && current.current.open)
          cache.current.set(instance.id, values);
        return values;
      }),
    );
    if (run !== sequence.current || !current.current.open) return;
    setProjects(
      settled
        .flatMap((result, index) =>
          result.status === 'fulfilled'
            ? result.value
            : cache.current.get(choices[index].id) || [],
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
      setSelected(0);
      if (!graph) void load();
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
    onClose();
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
          {graph
            ? 'Choose a project to explore its tasks in the graph.'
            : 'Find Codex projects and saved workspaces across enabled instances.'}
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
              count ? `saved-project-${active}` : undefined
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
                if (count)
                  setSelected(
                    (active + (event.key === 'ArrowDown' ? 1 : count - 1)) %
                      count,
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
            {count} {count === 1 ? 'project' : 'projects'}
          </span>
          {!graph && (
            <>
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
              <Button id="refresh-projects" onClick={() => void load()}>
                Refresh
              </Button>
            </>
          )}
        </div>
        <p hidden={!!graph} id="project-status" role="status">
          {status}
        </p>
      </div>
      <div id="project-results" role="listbox" aria-label="Codex projects">
        {graph && matches
          ? matches.map((group, index) => (
              <button
                key={group.key}
                type="button"
                id={`saved-project-${index}`}
                className={`saved-project${index === active ? ' selected' : ''}`}
                role="option"
                aria-selected={index === active}
                onClick={() => {
                  graph.choose(group.key);
                  onClose();
                }}
              >
                <Icon name="folder" />
                <span className="saved-project-text">
                  <strong>{group.name}</strong>
                  <small>
                    {group.entries[0].task.projectFolder ||
                      group.entries[0].task.cwd}
                  </small>
                </span>
                <span className="saved-project-instance">
                  {group.entries.length}{' '}
                  {group.entries.length === 1 ? 'task' : 'tasks'}
                </span>
              </button>
            ))
          : found.map((project, index) => (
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
        {!count && (graph || status !== loadingProjects) && (
          <p className="project-finder-empty">
            {graph
              ? 'No matching projects.'
              : projects.length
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
