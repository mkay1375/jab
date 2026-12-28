import { useQueries } from '@tanstack/react-query';
import { Check, GripVertical, MoreHorizontal, Search } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { preferenceStorage } from '../../../public/preferences.js';
import {
  compareProjects,
  openSavedProject,
  readSavedProjects,
  type SavedProject,
} from '../lib/projects.ts';
import { parsePins, reorderPins, type Pins } from '../lib/project-pins.ts';
import type { Instance } from '../lib/types.ts';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from './ui/popover.tsx';
import './recent-projects.css';

const preference = 'jab-pinned-projects';
interface Props {
  instances: Instance[];
  groups: { key: string }[];
  notify: (message: string) => void;
}

function useCatalog(instances: Instance[], groups: Props['groups']) {
  const queries = useQueries({
    queries: instances
      .filter((i) => i.enabled)
      .map((instance) => ({
        queryKey: ['saved-projects', instance],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          readSavedProjects(instance, signal),
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        refetchInterval: 120_000,
      })),
  });
  const projects = queries.flatMap((q) => q.data ?? []).sort(compareProjects);
  const names = new Map<string, number>();
  for (const { name, instanceName } of projects) {
    for (const label of [name, name + ' · ' + instanceName])
      names.set(label, (names.get(label) ?? 0) + 1);
  }
  const colors = new Map(groups.map((group, i) => [group.key, i]));
  const catalog = projects.map((project, index) => {
    let label = project.name;
    if (names.get(label)! > 1) label += ' · ' + project.instanceName;
    if (names.get(label)! > 1) label += ' · ' + project.path;
    return {
      ...project,
      mark: ['', 'market', 'support'][(colors.get(project.path) ?? index) % 3],
      label,
    };
  });
  return {
    catalog,
    loading: queries.some((q) => q.isPending),
    failed: queries.some((q) => q.isError),
    refresh: () =>
      queries.forEach((q) => {
        if (q.isStale) void q.refetch({ cancelRefetch: false });
      }),
  };
}

type Project = ReturnType<typeof useCatalog>['catalog'][number];

function ProjectName({ project }: { project: Project }) {
  return (
    <>
      <span className={'project-mark ' + project.mark} />
      <span className="shortcut-name">{project.label}</span>
    </>
  );
}

function PinList({
  projects,
  pins,
  save,
  loading,
  failed,
}: {
  projects: Project[];
  pins: Pins;
  save: (pins: Pins) => void;
  loading: boolean;
  failed: boolean;
}) {
  const [query, setQuery] = useState('');
  const [announcement, announce] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = projects.filter((p) =>
    terms.every((term) =>
      `${p.name} ${p.instanceName} ${p.path}`
        .toLocaleLowerCase()
        .includes(term),
    ),
  );
  const pinned = matches.filter((p) => pins.has(p.key));

  function toggle(project: Project) {
    const next = new Map(pins);
    if (!next.delete(project.key)) next.set(project.key, project.identity);
    save(next);
  }
  function move(from: number, to: number) {
    if (from === to || !pinned[to]) return;
    save(
      reorderPins(
        pins,
        pinned.map((p) => p.key),
        from,
        to,
      ),
    );
    announce(`${pinned[from].label}, ${to + 1} of ${pinned.length}`);
  }
  return (
    <PopoverContent
      side="top"
      align="end"
      className="pin-menu"
      aria-label="Pin projects"
      initialFocus={(type) => (type === 'touch' ? true : field.current)}
    >
      <div className="pin-heading">
        <h2>Pin projects</h2>
        <PopoverClose className="pin-done">Done</PopoverClose>
      </div>
      <label className="pin-search">
        <Search size={15} aria-hidden="true" />
        <input
          ref={field}
          aria-label="Search projects"
          value={query}
          autoComplete="off"
          placeholder="Search projects…"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && matches.length) {
              event.preventDefault();
              toggle(matches[0]);
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              event.currentTarget
                .closest('.pin-menu')
                ?.querySelector<HTMLElement>('.pin-choice')
                ?.focus();
            }
          }}
        />
      </label>
      <span className="sr-only" role="status">
        {announcement}
      </span>
      {failed && (
        <p className="pin-message">Some projects could not be refreshed.</p>
      )}
      <div className="pin-list" key={query}>
        {matches.map((project, index) => {
          const checked = pins.has(project.key);
          return (
            <div key={project.key} className="pin-row">
              {checked && pinned.length > 1 && (
                <PinGrip
                  name={project.label}
                  index={index}
                  count={pinned.length}
                  move={move}
                />
              )}
              <button
                className="pin-choice"
                role="checkbox"
                aria-checked={checked}
                title={project.instanceName + ' · ' + project.path}
                onClick={() => toggle(project)}
              >
                <ProjectName project={project} />
                <span className="pin-box" aria-hidden="true">
                  {checked && <Check size={12} strokeWidth={2.6} />}
                </span>
              </button>
            </div>
          );
        })}
        {!matches.length && (
          <p className="pin-message" role="status">
            {loading
              ? 'Loading projects…'
              : terms.length
                ? 'No matching projects'
                : 'No saved projects'}
          </p>
        )}
      </div>
    </PopoverContent>
  );
}

function PinGrip({
  name,
  index,
  count,
  move,
}: {
  name: string;
  index: number;
  count: number;
  move: (from: number, to: number) => void;
}) {
  const [drag, setDrag] = useState<{ pointer: number; target: number } | null>(
    null,
  );

  return (
    <button
      className="pin-grip"
      aria-label={'Reorder ' + name}
      title="Drag or use the up and down arrow keys to reorder"
      aria-keyshortcuts="ArrowUp ArrowDown Home End"
      onKeyDown={(event) => {
        const to = {
          ArrowUp: index - 1,
          ArrowDown: index + 1,
          Home: 0,
          End: count - 1,
        }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        const handle = event.currentTarget;
        move(index, to);
        requestAnimationFrame(() => {
          handle.focus({ preventScroll: true });
          handle.scrollIntoView({ block: 'nearest' });
        });
      }}
      onPointerDown={(event) => {
        if (event.isPrimary && event.button === 0) {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDrag({ pointer: event.pointerId, target: index });
        }
      }}
      onPointerMove={(event) => {
        if (event.pointerId !== drag?.pointer) return;
        const list = event.currentTarget.closest<HTMLElement>('.pin-list')!;
        const { top, bottom } = list.getBoundingClientRect();
        if (event.clientY < top + 18) list.scrollTop -= 12;
        if (event.clientY > bottom - 18) list.scrollTop += 12;
        const handles = [...list.querySelectorAll('.pin-grip')];
        const over = handles.findIndex(
          (el) => event.clientY < el.getBoundingClientRect().bottom,
        );
        const target = over < 0 ? count - 1 : over;
        if (target !== drag.target) setDrag({ ...drag, target });
      }}
      onPointerUp={(event) => {
        if (event.pointerId === drag?.pointer) move(index, drag.target);
        setDrag(null);
      }}
      onLostPointerCapture={() => setDrag(null)}
      data-dragging={!!drag}
    >
      <GripVertical size={15} aria-hidden="true" />
      {drag && drag.target !== index && (
        <span
          className="pin-drop"
          style={{
            top:
              (drag.target - index + (drag.target > index ? 1 : 0)) * 100 + '%',
          }}
        />
      )}
    </button>
  );
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const items = [...event.currentTarget.querySelectorAll('button')];
  const index = items.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
}

export function RecentProjects({ instances, groups, notify }: Props) {
  const { catalog, loading, failed, refresh } = useCatalog(instances, groups);
  const [pins, setPins] = useState(() =>
    parsePins(preferenceStorage.getItem(preference)),
  );
  const [open, setOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const opening = useRef(new Set<string>());
  const byKey = new Map(catalog.map((p) => [p.key, p]));
  const projects = [
    ...[...pins.keys()].flatMap((key) => byKey.get(key) ?? []),
    ...catalog.filter((p) => !pins.has(p.key)),
  ];
  const shortcuts = projects.filter((p) => pins.has(p.key) || p.lastUsed > 0);

  function save(next: Pins) {
    try {
      preferenceStorage.setItem(preference, JSON.stringify([...next.values()]));
      setPins(next);
      if (scroller.current) scroller.current.scrollLeft = 0;
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : 'Could not save pinned projects.',
      );
    }
  }
  async function launch(project: SavedProject) {
    if (opening.current.has(project.key)) return;
    opening.current.add(project.key);
    try {
      await openSavedProject(project);
    } catch (error) {
      notify(
        error instanceof Error ? error.message : 'Could not open project.',
      );
    } finally {
      opening.current.delete(project.key);
    }
  }
  useEffect(() => {
    const row = scroller.current!;
    function wheel(event: WheelEvent) {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      )
        return;
      const previous = row.scrollLeft;
      row.scrollLeft +=
        event.deltaY *
        (event.deltaMode === 1
          ? 20
          : event.deltaMode === 2
            ? row.clientWidth
            : 1);
      if (row.scrollLeft !== previous) event.preventDefault();
    }
    row.addEventListener('wheel', wheel, { passive: false });
    return () => row.removeEventListener('wheel', wheel);
  }, []);
  return (
    <>
      <span id="project-shortcuts-label">Recent / Pinned Projects:</span>
      <nav
        className="footer-projects"
        aria-labelledby="project-shortcuts-label"
      >
        <div className="recent-scroll" ref={scroller} onKeyDown={navigate}>
          <div className="recent-items">
            {shortcuts.map((project) => {
              const pinned = pins.has(project.key);
              const action = project.projectOpenUrl
                ? 'Open ' + project.label + ' in Codex'
                : 'Open terminal in ' + project.label;
              return (
                <button
                  key={project.key}
                  className="recent-project"
                  data-pinned={pinned}
                  aria-label={action}
                  aria-description={
                    pinned ? 'Pinned project' : 'Recent project'
                  }
                  title={project.instanceName + ' · ' + project.path}
                  onClick={() => void launch(project)}
                >
                  <ProjectName project={project} />
                </button>
              );
            })}
            {!shortcuts.length && (
              <span>
                {loading ? 'Loading projects…' : 'No recent projects'}
              </span>
            )}
          </div>
        </div>
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) refresh();
          }}
        >
          <PopoverTrigger
            className="icon-btn project-more"
            aria-label="Manage pinned projects"
            title="Pin or reorder projects"
          >
            <MoreHorizontal size={18} aria-hidden="true" />
          </PopoverTrigger>
          {open && (
            <PinList
              projects={projects}
              pins={pins}
              save={save}
              loading={loading}
              failed={failed}
            />
          )}
        </Popover>
      </nav>
    </>
  );
}
