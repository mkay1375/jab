import { invoke } from '@tauri-apps/api/core';
import { ListTodo, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { post, request } from '../lib/api.ts';
import { desktop } from '../lib/desktop.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import { instanceLabel, readProjects } from '../lib/projects.ts';
import type { BoardSnapshot, Instance, Todo } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import './todo-dialog.css';

// Project values are absolute paths.
const browseFolder = 'browse-folder';

interface Props {
  board: Pick<BoardSnapshot, 'drafts' | 'instances' | 'tasks'>;
  open: boolean;
  onClose: () => void;
  applyBoard: (board: BoardSnapshot) => void;
  instanceId?: string;
  cwd?: string | null;
}

type Fields = Pick<
  Todo,
  'id' | 'title' | 'instanceId' | 'cwd' | 'note' | 'browsed'
> & {
  prompt: string;
};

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

function destination(instance: Instance, instances: Instance[]) {
  const name = instanceLabel(instance);
  if (
    !instances.some(
      (other) => other.id !== instance.id && instanceLabel(other) === name,
    )
  )
    return name;
  return name + ' · ' + (instance.profile || instance.home || instance.id);
}

function unavailable(instance: Instance | undefined, supported: boolean) {
  if (!instance?.enabled) return 'Choose an enabled Codex instance.';
  if (instance.distro) return 'Starting Todos from WSL is unavailable.';
  if (!supported) return 'Starting Todos requires Codex Desktop on macOS.';
  if (instance.custom && !instance.profile)
    return 'Set a desktop profile in Board settings to start this Todo.';
  return '';
}

export function TodoDialog({
  board,
  open,
  onClose,
  applyBoard,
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
  const drafts = board.drafts ?? [];
  const selected = board.instances.find(
    (i) => i.enabled && i.id === instanceId,
  );
  const back = () => {
    dirty.current = false;
    setConfirmDiscard(false);
    setPage(undefined);
    setError('');
  };
  const close = () => {
    if (pending.current) return;
    if (dirty.current) {
      setConfirmDiscard((value) => !value);
      return;
    }
    if (page) return back();
    setStarted(undefined);
    setError('');
    onClose();
  };
  const dialog = useNativeDialog(open, close, !busy);
  useEffect(() => {
    if (!open || !desktop) return;
    let active = true;
    void invoke<{ os: string; desktop: boolean }>('capabilities').then(
      (caps) => {
        if (active) setSupported(caps.os === 'macos' && caps.desktop);
      },
      () => {
        if (active) setSupported(false);
      },
    );
    return () => {
      active = false;
    };
  }, [open]);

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
      setError(
        reason instanceof Error ? reason.message : 'Could not update Todos.',
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function edit({ id, title, cwd, instanceId, note, status, browsed }: Todo) {
    return run(async () => {
      const { prompt } = await request<{ prompt: string }>(
        '/api/todo/detail',
        post({ id }),
      );
      setPage({
        kind: status === 'draft' ? 'edit' : 'view',
        fields: { id, title, cwd, instanceId, note, prompt, browsed },
      });
    });
  }
  function change(action: 'delete' | 'send' | 'queue' | 'wake', todo: Todo) {
    return run(async () => {
      if (action !== 'delete') setStarted(todo.id);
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
        instanceId:
          selected?.id || board.instances.find((i) => i.enabled)?.id || '',
        cwd: selected && cwd ? cwd : '',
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
    : 'Todos';
  const launch = started && board.tasks.find((t) => t.id === started);
  return (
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
        {!page && (
          <Button variant="primary" disabled={busy} onClick={create}>
            <Icon name="plus" />
            New Todo
          </Button>
        )}
        <Button
          variant="icon"
          aria-label={page ? 'Back to Todos' : 'Close Todos'}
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
            Delete “{page.todo.title}” from JAB?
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
          instances={board.instances}
          busy={busy}
          supported={supported}
          back={close}
          discard={confirmDiscard ? back : undefined}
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
              back();
            })
          }
        />
      ) : (
        <>
          {launch && (
            <p role="status" className="todo-success">
              <Icon name="check" />“{launch.title}” is on the task board.
            </p>
          )}
          {drafts.length ? (
            <ul className="todo-list">
              {drafts.map((todo) => (
                <TodoRow
                  key={todo.id}
                  todo={
                    busy && started === todo.id
                      ? { ...todo, status: 'sending' }
                      : todo
                  }
                  instances={board.instances}
                  supported={supported}
                  busy={busy}
                  onEdit={() => void edit(todo)}
                  onDelete={() => {
                    setError('');
                    setPage({ kind: 'delete', todo });
                  }}
                  onOpen={() =>
                    void run(async () => {
                      applyBoard(
                        await request<BoardSnapshot>(
                          '/api/todo',
                          post({ action: 'open', id: todo.id }),
                        ),
                      );
                    })
                  }
                  onStart={() =>
                    void change(
                      todo.status === 'draft'
                        ? 'send'
                        : todo.status === 'created'
                          ? 'queue'
                          : 'wake',
                      todo,
                    )
                  }
                />
              ))}
            </ul>
          ) : (
            <div className="todo-empty">
              <ListTodo size={30} aria-hidden="true" />
              <h3>No saved Todos</h3>
              <p>
                Save a prompt here, then start it in Codex when you’re ready.
              </p>
            </div>
          )}
        </>
      )}
    </dialog>
  );
}

function TodoRow({
  todo,
  instances,
  supported,
  busy,
  onEdit,
  onDelete,
  onOpen,
  onStart,
}: {
  todo: Todo;
  instances: Instance[];
  supported: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onOpen: () => void;
  onStart: () => void;
}) {
  const instance = instances.find((row) => row.id === todo.instanceId);
  const reason = unavailable(instance, supported);
  const draft = todo.status === 'draft';
  const created = todo.status === 'created';
  const sending = todo.status === 'sending';
  const inspect = draft ? 'Edit Todo' : 'View Todo';
  return (
    <li aria-label={todo.title}>
      <div className="todo-row">
        <div className="todo-summary">
          <h3 dir="auto">{todo.title}</h3>
          <p>
            {instance ? destination(instance, instances) : 'Removed instance'} ·{' '}
            {todo.cwd}
          </p>
        </div>
        <div className="todo-actions">
          <Button
            variant="icon"
            disabled={busy}
            title={inspect}
            aria-label={inspect}
            onClick={onEdit}
          >
            <Icon name={draft ? 'rename' : 'note'} />
          </Button>
          <Button
            variant="icon"
            disabled={busy || sending}
            title="Delete Todo"
            aria-label="Delete Todo"
            onClick={onDelete}
          >
            <Trash2 className="icon" aria-hidden="true" />
          </Button>
          {todo.openUrl && !draft && !reason && (
            <Button
              disabled={busy}
              onClick={onOpen}
              aria-label="Open in Codex"
              title="Open in Codex"
            >
              <span className="todo-open-label">Open in Codex</span>
              <Icon name="open" />
            </Button>
          )}
          {todo.status !== 'review' && (
            <Button
              className="todo-start"
              disabled={
                busy ||
                sending ||
                !!reason ||
                (!draft && !created && !todo.openUrl)
              }
              onClick={onStart}
            >
              <Icon
                name={draft || created ? 'chatgpt' : 'refresh'}
                className={sending ? 'spin' : ''}
              />
              {draft
                ? 'Start in Codex'
                : created
                  ? 'Queue prompt'
                  : sending
                    ? 'Starting…'
                    : 'Retry wake'}
            </Button>
          )}
        </div>
      </div>
      {created && (
        <p role="status">
          Codex created the chat. Queue the prompt to start it in that same
          chat.
        </p>
      )}
      {todo.status === 'queued' && (
        <p role="status">
          Queued. The chat will appear on the board when Codex starts.
        </p>
      )}
      {todo.status === 'review' && (
        <p role="status">
          This chat has activity, but delivery wasn’t confirmed. Check it in
          Codex before deleting your saved prompt and note.
        </p>
      )}
      {todo.status === 'uncertain' && (
        <p role="status">
          Check the chat in Codex. Retry wake won’t resend the prompt.
        </p>
      )}
      {todo.error && <p role="alert">{todo.error}</p>}
      {reason && <p>{reason}</p>}
    </li>
  );
}

function TodoEditor({
  page,
  instances,
  busy,
  supported,
  browse,
  save,
  back,
  discard,
}: {
  page: Exclude<Page, { kind: 'delete' }>;
  instances: Instance[];
  busy: boolean;
  supported: boolean;
  browse: (fields: Fields, choose: (path: string) => void) => Promise<void>;
  save: (fields: Fields) => Promise<void>;
  back: () => void;
  discard?: () => void;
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
    !!path &&
    fields.cwd.length <= 4096 &&
    !!id &&
    fields.title.trim() &&
    fields.prompt.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!view && valid && !busy && !discard) void save(fields);
      }}
    >
      <fieldset disabled={busy || !!discard} className="dialog-body">
        <label className="form-field">
          Title
          <input
            autoFocus
            readOnly={view}
            maxLength={240}
            value={fields.title}
            onChange={(event) =>
              setFields({ ...fields, title: event.target.value })
            }
            dir="auto"
            placeholder="What needs doing?"
          />
        </label>
        {view ? (
          <p>
            {instance ? destination(instance, instances) : 'Removed instance'} ·{' '}
            {fields.cwd}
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
              <label className="form-field">
                Project
                <select
                  aria-label="Project"
                  value={path}
                  disabled={!canBrowse && !projects?.length}
                  onChange={(event) => {
                    const cwd = event.target.value;
                    if (cwd === browseFolder) {
                      void browse(fields, (folder) =>
                        setFields({ ...fields, cwd: folder, browsed: true }),
                      );
                      return;
                    }
                    setFields({ ...fields, cwd, browsed: undefined });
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
              </label>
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
            {reason && <p className="form-hint">{reason}</p>}
          </>
        )}
        <label className="form-field">
          Prompt
          <textarea
            readOnly={view}
            rows={5}
            maxLength={32000}
            value={fields.prompt}
            onChange={(event) =>
              setFields({ ...fields, prompt: event.target.value })
            }
            dir="auto"
            placeholder="Describe the task for Codex…"
          />
        </label>
        <label className="form-field">
          Private note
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
        {discard ? (
          <>
            <Button autoFocus onClick={back}>
              Keep editing
            </Button>
            <Button className="warning" onClick={discard}>
              Discard changes
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={back}>
              {view ? 'Done' : 'Cancel'}
            </Button>
            {!view && (
              <Button type="submit" variant="primary" disabled={busy || !valid}>
                {page.kind === 'new' ? 'Save Todo' : 'Save changes'}
              </Button>
            )}
          </>
        )}
      </footer>
    </form>
  );
}
