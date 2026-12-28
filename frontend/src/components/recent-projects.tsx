import { useQueries } from '@tanstack/react-query';
import {
  Check,
  GripVertical,
  MoreHorizontal,
  Eye,
  EyeOff,
  Pin,
  Search,
  X,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { measureLayout } from '../lib/layout-motion.ts';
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
const foldedKey = 'jab-hide-projects';

interface Props {
  instances: Instance[];
  groups: { key: string }[];
  notify: (message: string, undo?: () => void) => void;
  closed: Pins;
  saveClosed: (next: Pins) => void;
  dismissUndo: (undo: () => void) => void;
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
  closed,
  restore,
  save,
  loading,
  failed,
}: {
  projects: Project[];
  pins: Pins;
  closed: Pins;
  restore: (keys: string[]) => void;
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
  const active = matches.filter((p) => !closed.has(p.key));
  const hidden = matches.filter((p) => closed.has(p.key));
  const pinned = active.filter((p) => pins.has(p.key));

  function reopen(items: Project[]) {
    if (!matchMedia('(pointer:coarse)').matches)
      field.current?.focus({ preventScroll: true });
    restore(items.map((p) => p.key));
    announce(
      items.length === 1 ? items[0].label + ' restored' : 'Shortcuts restored',
    );
  }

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
      aria-label="Project shortcuts"
      initialFocus={(type) => (type === 'touch' ? true : field.current)}
    >
      <div className="pin-heading">
        <h2>Project shortcuts</h2>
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
              if (hidden.length) reopen([hidden[0]]);
              else toggle(active[0]);
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              event.currentTarget
                .closest('.pin-menu')
                ?.querySelector<HTMLElement>('.reopen-project, .pin-choice')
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
        {hidden.length > 0 && (
          <>
            <div className="shortcut-section">
              Closed
              {hidden.length > 1 && !terms.length && (
                <button className="pin-done" onClick={() => reopen(hidden)}>
                  Restore all
                </button>
              )}
            </div>
            {hidden.map((project) => (
              <button
                key={project.key}
                className="reopen-project"
                aria-label={'Restore ' + project.label}
                title={
                  pins.has(project.key)
                    ? 'Restore to pinned projects'
                    : 'Restore to recent projects'
                }
                onClick={() => reopen([project])}
              >
                <ProjectName project={project} />
                {pins.has(project.key) && <Pin size={12} aria-label="Pinned" />}
                <span>Restore</span>
              </button>
            ))}
          </>
        )}
        {active.length > 0 && (
          <div className="shortcut-section">Pin projects</div>
        )}
        {active.map((project, index) => {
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
  const button = event.target as HTMLButtonElement;
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      button.classList.contains('shortcut-close')
        ? '.shortcut-close'
        : '.shortcut-open',
    ),
  ];
  const index = items.indexOf(button);
  if (index < 0) return;
  const next = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
}

export function RecentProjects({
  instances,
  groups,
  notify,
  closed,
  saveClosed,
  dismissUndo,
}: Props) {
  const { catalog, loading, failed, refresh } = useCatalog(instances, groups);
  const [pins, setPins] = useState(() =>
    parsePins(preferenceStorage.getItem(preference)),
  );
  const [open, setOpen] = useState(false);
  const [folded, setFolded] = useState(
    () => preferenceStorage.getItem(foldedKey) === 'true',
  );
  const scroller = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const pendingUndo = useRef<(() => void) | null>(null);
  const playMotion = useRef<(() => void) | undefined>(undefined);
  const opening = useRef(new Set<string>());
  const byKey = new Map(catalog.map((p) => [p.key, p]));
  const projects = [
    ...[...pins.keys()].flatMap((key) => byKey.get(key) ?? []),
    ...catalog.filter((p) => !pins.has(p.key)),
  ];
  const eligible = projects.filter((p) => pins.has(p.key) || p.lastUsed > 0);
  const shortcuts = eligible.filter((p) => !closed.has(p.key));

  function prepareMotion(restoring: string[] = []) {
    const row = scroller.current;
    if (!row || row.closest('[inert]')) return;
    const move = measureLayout(
      row.querySelectorAll<HTMLElement>('.recent-project'),
    );
    if (!move) return;
    playMotion.current = () => {
      move();
      for (const button of row.querySelectorAll<HTMLButtonElement>(
        '.shortcut-open',
      )) {
        if (!restoring.includes(button.dataset.key!)) continue;
        button.parentElement?.animate(
          [
            { opacity: 0, transform: 'scale(.94)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 165, delay: 65, fill: 'backwards', easing: 'ease-out' },
        );
      }
    };
  }

  useLayoutEffect(() => {
    playMotion.current?.();
    playMotion.current = undefined;
  }, [closed]);

  function persist(write: () => void) {
    try {
      write();
      return true;
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : 'Could not save project shortcuts.',
      );
      return false;
    }
  }

  function reveal(target: HTMLElement) {
    const row = scroller.current;
    const chip = target.closest<HTMLElement>('.recent-project');
    if (!row || !chip) return;
    const bounds = row.getBoundingClientRect();
    // Measure the destination, even while the neighboring shortcuts are sliding.
    const left = chip.offsetLeft - row.scrollLeft;
    if (left < 8) row.scrollLeft += left - 8;
    else if (left + chip.clientWidth > bounds.width - 8)
      row.scrollLeft += left + chip.clientWidth - bounds.width + 8;
  }

  function restore(keys: string[], undo = false) {
    if (pendingUndo.current) dismissUndo(pendingUndo.current);
    pendingUndo.current = null;
    // Undo may run after switching to Graph and back. Keep later restorations.
    const next = undo
      ? parsePins(preferenceStorage.getItem('jab-closed-projects'))
      : new Map(closed);
    for (const key of keys) next.delete(key);
    if (!persist(() => saveClosed(next))) return;
    if (!scroller.current) return;
    prepareMotion(keys);
    requestAnimationFrame(() => {
      const restored = Array.from(
        scroller.current?.querySelectorAll<HTMLButtonElement>(
          '.shortcut-open',
        ) || [],
      ).find((node) => keys.includes(node.dataset.key!));
      if (restored) reveal(restored);
      if (undo)
        (restored && !restored.closest('[inert]')
          ? restored
          : toggle.current
        )?.focus({
          preventScroll: true,
        });
    });
  }

  function dismiss(project: Project, index: number, focusClose: boolean) {
    const nextClosed = new Map(closed).set(project.key, project.identity);
    if (!persist(() => saveClosed(nextClosed))) return;
    prepareMotion();
    pendingUndo.current = () => restore([project.key], true);
    notify(
      project.label.length > 30
        ? 'Project shortcut closed'
        : project.label + ' shortcut closed',
      pendingUndo.current,
    );
    requestAnimationFrame(() => {
      const buttons = scroller.current?.querySelectorAll<HTMLButtonElement>(
        focusClose ? '.shortcut-close' : '.shortcut-open',
      );
      const next =
        buttons?.[index] ??
        buttons?.[index - 1] ??
        scroller.current?.querySelector<HTMLButtonElement>(
          '.restore-projects',
        ) ??
        more.current;
      next?.focus({ preventScroll: true });
    });
  }

  function save(next: Pins) {
    if (
      !persist(() =>
        preferenceStorage.setItem(
          preference,
          JSON.stringify([...next.values()]),
        ),
      )
    )
      return;
    setPins(next);
    if (scroller.current) scroller.current.scrollLeft = 0;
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
      <button
        ref={toggle}
        id="project-shortcuts-label"
        aria-expanded={!folded}
        aria-controls="project-shortcuts"
        title={folded ? 'Show project shortcuts' : 'Hide project shortcuts'}
        onClick={() => {
          setOpen(false);
          if (
            persist(() => preferenceStorage.setItem(foldedKey, String(!folded)))
          )
            setFolded(!folded);
        }}
      >
        {folded ? (
          <Eye size={18} strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <EyeOff size={18} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>
          <span className="shortcut-prefix">Recent / Pinned </span>Projects
        </span>
      </button>
      <nav
        id="project-shortcuts"
        aria-hidden={folded}
        inert={folded}
        className="footer-projects"
        aria-labelledby="project-shortcuts-label"
      >
        <div
          className="recent-scroll"
          ref={scroller}
          onKeyDown={navigate}
          onFocus={(event) => {
            if (event.target.matches(':focus-visible')) reveal(event.target);
          }}
        >
          <div className="recent-items">
            {shortcuts.map((project, index) => {
              const pinned = pins.has(project.key);
              const action = project.projectOpenUrl
                ? 'Open ' + project.label + ' in Codex'
                : 'Open terminal in ' + project.label;
              return (
                <div
                  key={project.key}
                  className="recent-project"
                  data-pinned={pinned}
                >
                  <button
                    className="shortcut-open"
                    data-key={project.key}
                    aria-label={action}
                    aria-description={
                      pinned ? 'Pinned project' : 'Recent project'
                    }
                    aria-keyshortcuts="Delete Backspace"
                    title={project.instanceName + ' · ' + project.path}
                    onClick={() => void launch(project)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Delete' && event.key !== 'Backspace')
                        return;
                      event.preventDefault();
                      if (!event.repeat) dismiss(project, index, false);
                    }}
                  >
                    <ProjectName project={project} />
                  </button>
                  <button
                    className="shortcut-close"
                    title={'Close ' + project.label + ' shortcut'}
                    aria-label={'Close ' + project.label + ' shortcut'}
                    onClick={() => dismiss(project, index, true)}
                  >
                    <X size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
            {!shortcuts.length &&
              (loading ? (
                <span>Loading projects…</span>
              ) : eligible.length ? (
                <button
                  className="restore-projects"
                  onClick={() =>
                    restore(
                      eligible.map((p) => p.key),
                      true,
                    )
                  }
                >
                  Restore all shortcuts
                </button>
              ) : (
                <span>No recent projects</span>
              ))}
          </div>
        </div>
        <Popover
          open={open}
          onOpenChange={(next, details) => {
            // WebKit can scroll to the document end when it removes a focused input.
            if (!next && details.reason === 'escape-key')
              more.current?.focus({ preventScroll: true });
            setOpen(next);
            if (next) {
              if (pendingUndo.current) dismissUndo(pendingUndo.current);
              pendingUndo.current = null;
              refresh();
            }
          }}
        >
          <PopoverTrigger
            ref={more}
            className="icon-btn project-more"
            aria-label="Manage project shortcuts"
            title="Pin, reorder or restore projects"
          >
            <MoreHorizontal size={18} aria-hidden="true" />
          </PopoverTrigger>
          {open && (
            <PinList
              projects={projects}
              pins={pins}
              closed={closed}
              restore={restore}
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
