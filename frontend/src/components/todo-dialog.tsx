import { isCodex } from '../lib/agents.ts';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { preferenceStorage } from '../../../public/preferences.js';
import { post, request } from '../lib/api.ts';
import { desktop } from '../lib/desktop.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import { instanceLabel, readProjects } from '../lib/projects.ts';
import type { BoardSnapshot, Instance, Todo } from '../lib/types.ts';
import {
  ModelPicker,
  ReasoningPicker,
  reasoningLabels,
} from './model-picker.tsx';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { TodoSkills, type Skill } from './todo-skills.tsx';
import './todo-dialog.css';

// Project values are absolute paths.
const browseFolder = 'browse-folder';

interface Props {
  board: Pick<BoardSnapshot, 'drafts' | 'instances' | 'tasks'>;
  notify: (message: string) => void;
  applyBoard: (board: BoardSnapshot) => void;
  defaults?: Instance[];
  instanceId?: string;
  cwd?: string | null;
}

type Fields = Pick<
  Todo,
  | 'id'
  | 'title'
  | 'instanceId'
  | 'cwd'
  | 'note'
  | 'browsed'
  | 'model'
  | 'reasoning'
> & {
  prompt: string;
  skills?: Skill[];
};

const defaultsKey = 'jab-todo-defaults';

function todoDefaults(
  instances: Instance[],
  selected?: Instance,
  cwd?: string | null,
) {
  let saved: Partial<Fields> | undefined;
  try {
    saved = JSON.parse(preferenceStorage.getItem(defaultsKey) || 'null');
  } catch {
    // Ignore damaged preferences.
  }
  const instance =
    selected ||
    instances.find((i) => i.enabled && i.id === saved?.instanceId) ||
    instances.find((i) => i.enabled);
  const instanceId = instance?.id || '';
  const project = selected && cwd;
  if (!saved || !instanceId || instanceId !== saved.instanceId)
    return { instanceId, cwd: project || '' };
  return {
    instanceId,
    cwd: project || (typeof saved.cwd === 'string' ? saved.cwd : ''),
    model: typeof saved.model === 'string' ? saved.model : undefined,
    reasoning:
      typeof saved.reasoning === 'string' &&
      Object.hasOwn(reasoningLabels, saved.reasoning)
        ? saved.reasoning
        : undefined,
  };
}

type Page =
  | { kind: 'new' | 'edit' | 'view'; fields: Fields }
  | { kind: 'delete'; todo: Todo };

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Some desktop webviews don't expose secure-context methods.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (b, i) =>
      ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0'),
  ).join('');
}

export function destination(instance: Instance, instances: Instance[]) {
  const name = instanceLabel(instance);
  if (
    !instances.some(
      (other) => other.id !== instance.id && instanceLabel(other) === name,
    )
  )
    return name;
  return name + ' · ' + (instance.profile || instance.home || instance.id);
}

export function unavailable(
  instance: Instance | undefined,
  supported: boolean,
) {
  if (!instance?.enabled || !isCodex(instance))
    return 'Choose an enabled Codex instance.';
  if (instance.distro) return 'Starting Todos from WSL is unavailable.';
  if (instance.todoEligible === false)
    return 'Windows can only start Todos in the default Codex home.';
  if (!supported)
    return instance.todoEligible === true
      ? 'Install or update Codex Desktop from the Microsoft Store and restart JAB.'
      : 'Starting Todos requires Codex Desktop on macOS or Windows.';
  if (instance.custom && !instance.profile)
    return 'Set a desktop profile in Board settings to start this Todo.';
  return '';
}

export function useTodos({
  board,
  notify,
  applyBoard,
  defaults,
  instanceId,
  cwd,
}: Props) {
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState<string>();
  const [supported, setSupported] = useState(!desktop);
  const pending = useRef(false);
  const dirty = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const codex = board.instances.filter(isCodex);
  const selected = codex.find((i) => i.enabled && i.id === instanceId);
  const back = () => {
    dirty.current = false;
    setConfirmDiscard(false);
    setPage(undefined);
    setError('');
  };
  const close = () => {
    if (pending.current) return;
    if (dirty.current) {
      setConfirmDiscard(true);
      return;
    }
    back();
  };
  const keepEditing = () => setConfirmDiscard(false);
  const confirmation = useNativeDialog(confirmDiscard, keepEditing);
  const dialog = useNativeDialog(!!page, close, !busy);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void invoke<{ os: string; desktop: boolean }>('capabilities').then(
      (caps) => {
        if (active)
          setSupported(
            (caps.os === 'macos' || caps.os === 'windows') && caps.desktop,
          );
      },
      () => {
        if (active) setSupported(false);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function run(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setStarted(undefined);
    try {
      await work();
    } catch (reason) {
      setStarted(undefined);
      const message =
        reason instanceof Error ? reason.message : 'Could not update Todos.';
      if (page) setError(message);
      else notify(message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function edit({
    id,
    title,
    cwd,
    instanceId,
    note,
    status,
    browsed,
    model,
    reasoning,
  }: Todo) {
    return run(async () => {
      const { prompt, skills } = await request<{
        prompt: string;
        skills?: Skill[];
      }>('/api/todo/detail', post({ id }));
      setPage({
        kind: status === 'draft' ? 'edit' : 'view',
        fields: {
          id,
          title,
          cwd,
          instanceId,
          note,
          prompt,
          skills,
          browsed,
          model,
          reasoning,
        },
      });
    });
  }
  function change(
    action: 'delete' | 'send' | 'queue' | 'wake' | 'open',
    todo: Todo,
  ) {
    return run(async () => {
      if (action !== 'delete' && action !== 'open') setStarted(todo.id);
      const updated = await request<BoardSnapshot>(
        '/api/todo',
        post({ action, id: todo.id }),
      );
      applyBoard(updated);
      if (action === 'delete') back();
    });
  }

  function create() {
    setError('');
    setStarted(undefined);
    setPage({
      kind: 'new',
      fields: {
        id: newId(),
        title: '',
        note: '',
        prompt: '',
        ...todoDefaults(defaults ?? codex, selected, cwd),
      },
    });
  }

  const title = page
    ? {
        new: 'New Todo',
        edit: 'Edit Todo',
        view: 'View Todo',
        delete: 'Delete Todo?',
      }[page.kind]
    : '';
  return {
    busy,
    started,
    supported,
    create,
    edit,
    remove: (todo: Todo) => setPage({ kind: 'delete', todo }),
    change,
    modal: (
      <>
        <dialog
          {...dialog}
          className="todo-dialog"
          aria-labelledby="todo-heading"
          onChangeCapture={({ target }) => {
            if (
              target instanceof HTMLSelectElement &&
              target.value === browseFolder
            )
              return;
            dirty.current = true;
          }}
        >
          <header className="dialog-head">
            <h2 id="todo-heading">{title}</h2>
            <Button
              variant="icon"
              aria-label="Close"
              onClick={close}
              disabled={busy}
            >
              <Icon name="close" />
            </Button>
          </header>
          {error && (
            <p role="alert" className="todo-error">
              {error}
            </p>
          )}
          {page?.kind === 'delete' ? (
            <>
              <div className="dialog-body">
                Delete “{page.todo.title || page.todo.preview}” from JAB?
                {page.todo.status === 'created' &&
                  ' The empty chat will stay in Codex.'}
                {['queued', 'uncertain', 'review'].includes(page.todo.status) &&
                  ' This won’t cancel queued or running work in Codex.'}
              </div>
              <footer className="dialog-footer">
                <Button disabled={busy} onClick={back}>
                  Cancel
                </Button>
                <Button
                  className="warning"
                  disabled={busy}
                  onClick={() => void change('delete', page.todo)}
                >
                  Delete Todo
                </Button>
              </footer>
            </>
          ) : page ? (
            <TodoEditor
              page={page}
              instances={codex}
              busy={busy}
              supported={supported}
              markDirty={() => {
                dirty.current = true;
              }}
              back={close}
              browse={(fields, choose) =>
                run(async () => {
                  const path = await request<string | null>(
                    '/api/browse-folder?instanceId=' +
                      encodeURIComponent(fields.instanceId),
                    post({ id: fields.id }),
                  );
                  if (path) {
                    dirty.current = true;
                    choose(path);
                  }
                })
              }
              save={(fields) =>
                run(async () => {
                  applyBoard(
                    await request<BoardSnapshot>(
                      '/api/todo',
                      post({ action: 'save', ...fields }),
                    ),
                  );
                  if (page.kind === 'new') {
                    // Folder picker grants belong to one Todo. Restore only catalog paths.
                    const { instanceId, cwd, model, reasoning } = fields;
                    try {
                      preferenceStorage.setItem(
                        defaultsKey,
                        JSON.stringify({ instanceId, cwd, model, reasoning }),
                      );
                      await preferenceStorage.whenSaved();
                    } catch {
                      notify(
                        'Todo saved, but JAB could not remember your choices.',
                      );
                    }
                  }
                  back();
                })
              }
            />
          ) : null}
        </dialog>
        <dialog
          {...confirmation}
          className="todo-discard"
          role="alertdialog"
          aria-labelledby="discard-heading"
          aria-describedby="discard-description"
        >
          <div className="dialog-body">
            <h2 id="discard-heading">Discard changes?</h2>
            <p id="discard-description">
              {page?.kind === 'new'
                ? 'This Todo hasn’t been saved. Your changes will be lost.'
                : 'Your changes to this Todo will be lost.'}
            </p>
          </div>
          <footer className="dialog-footer">
            <Button onClick={keepEditing}>Keep editing</Button>
            <Button className="warning" onClick={back}>
              Discard changes
            </Button>
          </footer>
        </dialog>
      </>
    ),
  };
}

function TodoEditor({
  page,
  instances,
  busy,
  supported,
  browse,
  save,
  back,
  markDirty,
}: {
  page: Exclude<Page, { kind: 'delete' }>;
  instances: Instance[];
  busy: boolean;
  supported: boolean;
  browse: (fields: Fields, choose: (path: string) => void) => Promise<void>;
  save: (fields: Fields) => Promise<void>;
  back: () => void;
  markDirty: () => void;
}) {
  const [fields, setFields] = useState(page.fields);
  const [projects, setProjects] =
    useState<Awaited<ReturnType<typeof readProjects>>>();
  const [failure, setFailure] = useState('');
  const [refresh, setRefresh] = useState(0);
  const instance = instances.find((i) => i.id === fields.instanceId);
  const reason = unavailable(instance, supported);
  const view = page.kind === 'view';
  const id = instance?.enabled ? instance.id : undefined;
  useEffect(() => {
    setProjects(undefined);
    setFailure('');
    if (!id || view) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readProjects(id, signal).then(
      (rows) => {
        if (!signal.aborted) setProjects(rows);
      },
      () => {
        if (!signal.aborted)
          setFailure('Could not load projects for this instance.');
      },
    );
    return () => controller.abort();
  }, [id, refresh, view]);
  const canBrowse = !!id && !instance?.distro;
  const selectedProject = projects?.find((p) => p.path === fields.cwd);
  const custom =
    fields.browsed && !selectedProject && !instance?.distro ? fields.cwd : '';
  const path = selectedProject?.path || custom;
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const p of projects ?? []) {
    if (names.has(p.name)) duplicates.add(p.name);
    names.add(p.name);
  }
  const valid =
    !!path && fields.cwd.length <= 4096 && !!id && fields.prompt.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!view && valid && !busy) void save(fields);
      }}
    >
      <fieldset disabled={busy} className="dialog-body">
        <label className="form-field">
          Title <span className="optional-title">(optional)</span>
          <input
            autoFocus
            readOnly={view}
            maxLength={240}
            value={fields.title}
            onChange={(event) =>
              setFields({ ...fields, title: event.target.value })
            }
            dir="auto"
            placeholder="Leave blank to show a prompt preview"
          />
        </label>
        {view ? (
          <p>
            {instance ? destination(instance, instances) : 'Removed instance'} ·{' '}
            {fields.cwd}
            {fields.model && ' · ' + fields.model}
            {fields.reasoning && ' · ' + reasoningLabels[fields.reasoning]}
          </p>
        ) : (
          <>
            <div className="todo-destination">
              <label className="form-field">
                Codex instance
                <select
                  aria-label="Codex instance"
                  value={id ?? ''}
                  onChange={(event) =>
                    setFields({
                      ...fields,
                      instanceId: event.target.value,
                      skills: undefined,
                      model: undefined,
                      reasoning: undefined,
                      cwd: '',
                      browsed: undefined,
                    })
                  }
                >
                  <option value="" disabled>
                    Choose an instance
                  </option>
                  {instances
                    .filter((i) => i.enabled)
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {destination(i, instances)}
                      </option>
                    ))}
                </select>
              </label>
              <div className="form-field">
                <div className="todo-project-label">
                  <label htmlFor="todo-project">Project</label>
                  {id && (
                    <Button
                      variant="icon"
                      title="Refresh projects"
                      aria-label="Refresh projects"
                      disabled={!projects && !failure}
                      onClick={() => setRefresh((v) => v + 1)}
                    >
                      <Icon name="refresh" />
                    </Button>
                  )}
                </div>
                <select
                  id="todo-project"
                  aria-label="Project"
                  value={path}
                  disabled={!canBrowse && !projects?.length}
                  onChange={(event) => {
                    const cwd = event.target.value;
                    if (cwd === browseFolder) {
                      void browse(fields, (folder) =>
                        setFields({
                          ...fields,
                          cwd: folder,
                          skills:
                            folder === fields.cwd ? fields.skills : undefined,
                          browsed: true,
                        }),
                      );
                      return;
                    }
                    setFields({
                      ...fields,
                      cwd,
                      skills: undefined,
                      browsed: undefined,
                    });
                  }}
                >
                  <option value="" disabled>
                    {id && !projects && !failure
                      ? 'Loading…'
                      : 'Choose a project'}
                  </option>
                  {custom && (
                    <option value={custom}>
                      {custom.split(/[\\/]/).pop() || custom}
                    </option>
                  )}
                  {projects?.map((p) => (
                    <option
                      key={p.path}
                      value={p.path}
                      disabled={p.path.length > 4096}
                    >
                      {p.name}
                      {duplicates.has(p.name) ? ' · ' + p.path : ''}
                    </option>
                  ))}
                  {canBrowse && (
                    <option className="todo-browse" value={browseFolder}>
                      Browse folder…
                    </option>
                  )}
                </select>
              </div>
            </div>
            <div className="todo-path">
              <span>
                {path ||
                  failure ||
                  (fields.cwd && projects
                    ? 'Choose an available folder. Previous folder was ' +
                      fields.cwd
                    : projects?.length === 0
                      ? 'No saved projects found.'
                      : '')}
              </span>
            </div>
            <div className="todo-destination">
              <ModelPicker
                key={fields.instanceId}
                id="todo-model"
                className="form-field"
                instanceId={instance?.distro ? undefined : id}
                disabled={!id || !!instance?.distro}
                model={fields.model}
                onChange={(model, levels) =>
                  setFields({
                    ...fields,
                    model,
                    reasoning:
                      levels?.length &&
                      fields.reasoning &&
                      !levels.includes(fields.reasoning)
                        ? ''
                        : fields.reasoning,
                  })
                }
              >
                {(levels) => (
                  <ReasoningPicker
                    id="todo-reasoning"
                    className="form-field"
                    disabled={!id || !!instance?.distro}
                    levels={levels}
                    reasoning={fields.reasoning}
                    onChange={(reasoning) =>
                      setFields({ ...fields, reasoning })
                    }
                  />
                )}
              </ModelPicker>
            </div>
            {reason && <p className="form-hint">{reason}</p>}
          </>
        )}
        <TodoSkills
          key={JSON.stringify([id, fields.cwd, fields.browsed])}
          id={fields.id}
          instanceId={fields.instanceId}
          cwd={path || ''}
          browsed={!!fields.browsed}
          disabled={!id || !path || !!instance?.distro}
          view={view}
          selected={fields.skills ?? []}
          prompt={fields.prompt}
          onChange={(prompt, skills) => {
            markDirty();
            setFields({ ...fields, prompt, skills });
          }}
        />
        <label className="form-field">
          Note
          <textarea
            readOnly={view}
            rows={2}
            maxLength={4000}
            value={fields.note}
            onChange={(event) =>
              setFields({ ...fields, note: event.target.value })
            }
            dir="auto"
            placeholder="Optional. Excluded from the Codex prompt."
          />
        </label>
      </fieldset>
      <footer className="dialog-footer">
        <Button disabled={busy} onClick={back}>
          {view ? 'Done' : 'Cancel'}
        </Button>
        {!view && (
          <Button type="submit" variant="primary" disabled={busy || !valid}>
            {page.kind === 'new' ? 'Save Todo' : 'Save changes'}
          </Button>
        )}
      </footer>
    </form>
  );
}
