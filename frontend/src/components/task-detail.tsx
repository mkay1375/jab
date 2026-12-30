import { chatTarget } from '../../../public/card-click.js';
import {
  isCodex,
  environmentName,
  harnessNames,
  statusLabels,
  transcriptAccess,
} from '../lib/agents.ts';
import { Network, Sparkles } from 'lucide-react';
import { TaskColumnSelect, TaskMoveButton } from './task-column.tsx';
import { CardTags, TagPicker } from './task-tags.tsx';
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { projectLabel } from '../../../public/board-model.js';
import { request } from '../lib/api.ts';
import { type EditField, type TaskActions } from '../lib/task-actions.ts';
import type { BoardSnapshot, ChatData, TaskEntry } from '../lib/types.ts';
import { CopyChatLink, codexLink } from './copy-chat-link.tsx';
import { Icon } from './icon.tsx';
import {
  AutoResolveControl,
  AutoResolvePanel,
  capturePending,
  CodexLink,
  entryKey,
  InlineEditor,
  instanceName,
  PendingFeedback,
  ProjectLinks,
  StatusView,
  TaskMarkdown,
  TaskMoveError,
  TaskNote,
  taskIsDone,
  TerminalButton,
  useNativeDialog,
  usePendingFocus,
} from './task-shared.tsx';

interface TaskConnections {
  parent?: TaskEntry;
  children: TaskEntry[];
  show: (entry: TaskEntry) => void;
  inspect: (entry: TaskEntry) => void;
}
export interface TaskDetailProps {
  graph?: TaskConnections;
  entry: TaskEntry | null;
  board: BoardSnapshot;
  actions: TaskActions;
  onClose: () => void;
  onEditingChange?: (active: boolean) => void;
}
export function TaskDetail({
  entry,
  board,
  actions,
  onClose,
  graph,
  onEditingChange,
}: TaskDetailProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const last = useRef(entry);
  const task = entry?.task;
  const link =
    task && isCodex(task)
      ? codexLink(task.openUrl)
      : chatTarget(task) && task?.chatLink;
  if (entry) last.current = entry;
  const guard = useRef<() => boolean>(() => true);
  const close = () => {
    if (guard.current()) onClose();
  };
  useNativeDialog(dialog, Boolean(entry), onClose, () => guard.current());
  return (
    <dialog
      ref={dialog}
      className="drawer"
      id="detail-dialog"
      aria-labelledby="detail-title"
    >
      <header className="dialog-head">
        <span className="subtle" tabIndex={-1}>
          Task details
        </span>
        {entry && link && (
          <CopyChatLink
            key={entry.task.id + link}
            agent={harnessNames[entry.task.harness ?? 'codex']}
            link={link}
            disabled={actions.pending.has(entry.task.id)}
          />
        )}
        <button
          type="button"
          className="icon-btn"
          data-close="detail-dialog"
          aria-label="Close task details"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      {last.current && (
        <TaskDetailContent
          key={entryKey(last.current)}
          entry={last.current}
          open={Boolean(entry)}
          board={board}
          actions={actions}
          graph={graph}
          guard={guard}
          close={close}
          onEditingChange={onEditingChange}
        />
      )}
    </dialog>
  );
}
function TaskDetailContent({
  entry,
  open,
  board,
  actions,
  guard,
  close,
  graph,
  onEditingChange,
}: {
  entry: TaskEntry;
  open: boolean;
  board: BoardSnapshot;
  actions: TaskActions;
  close: () => void;
  graph?: TaskConnections;
  guard: MutableRefObject<() => boolean>;
  onEditingChange?: (active: boolean) => void;
}) {
  const { task, kind, status } = entry;
  const pending = actions.pending.get(task.id);
  const body = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLElement>(null);
  usePendingFocus(body, pending);
  usePendingFocus(footer, pending);
  const [tab, setTab] = useState<'prompt' | 'chat'>('prompt');
  const [editing, setEditing] = useState<EditField | null>(null);
  const [editorPending, setEditorPending] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [suggestedUrl, setSuggestedUrl] = useState<string>();
  const editCallback = useRef(onEditingChange);
  editCallback.current = onEditingChange;
  useEffect(() => {
    editCallback.current?.(open && Boolean(editing));
    return () => {
      if (editing) editCallback.current?.(false);
    };
  }, [editing, open]);
  useEffect(() => {
    if (!open) {
      setEditing(null);
      setLinkOpen(false);
      setTab('prompt');
    }
  }, [open]);
  guard.current = () => {
    if (editorPending) return false;
    setEditing(null);
    return true;
  };
  const finishEdit = () => {
    setEditing(null);
    requestAnimationFrame(() =>
      body.current
        ?.querySelector<HTMLElement>('#detail-rename, .task-note')
        ?.focus({ preventScroll: true }),
    );
  };
  const startEdit = (field: EditField) => {
    const active = document.querySelector<HTMLTextAreaElement>(
      '.task-inline-editor textarea',
    );
    if (active) {
      active.focus();
      return;
    }
    setEditing(field);
  };
  const { blocked, notice } = transcriptAccess(task, board.instances);
  // Some sources expose only the thread timestamp until a turn is available.
  const key = [
    'task-content',
    kind,
    task.id,
    task.turn?.id ?? task.updatedAt,
    task.turn?.completedAt,
    task.userMessageCount,
    task.transcriptRevision,
    blocked,
  ] as const;
  const client = useQueryClient();
  const base = '/api/chats/' + encodeURIComponent(task.id);
  const content = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => request<ChatData>(base, { signal }),
    enabled: open && !blocked,
    gcTime: isCodex(task) ? undefined : 0,
    staleTime: Infinity,
    retry: false,
  });
  const updateContent = useMutation({
    mutationKey: key,
    mutationFn: async (older: boolean) => {
      const cursor = older ? content.data?.nextCursor : null;
      const data = await request<ChatData>(
        base + (cursor ? '?' + new URLSearchParams({ before: cursor }) : ''),
      );
      // Do not recreate an obsolete page after a revision change or removal.
      if (!client.getQueryState(key)) return;
      client.setQueryData<ChatData>(key, (previous) =>
        older && previous
          ? { ...data, messages: [...data.messages, ...previous.messages] }
          : data,
      );
    },
  });
  const loading = content.isFetching || updateContent.isPending;
  const failure = updateContent.error?.message || content.error?.message;
  const date = new Date((task.createdAt ?? task.updatedAt ?? NaN) * 1000);
  const link = (url?: string) => {
    setSuggestedUrl(url);
    setLinkOpen(true);
  };
  return (
    <>
      <div
        ref={body}
        className="drawer-body"
        id="detail-body"
        data-task-pending={pending?.lane}
        aria-busy={pending ? true : undefined}
        tabIndex={pending ? -1 : undefined}
        onClickCapture={(event) => capturePending(pending, event)}
        onAuxClickCapture={(event) => capturePending(pending, event)}
        onDoubleClickCapture={(event) => capturePending(pending, event)}
        onKeyDownCapture={(event) => capturePending(pending, event)}
      >
        <div className="drawer-meta">
          <span className="project-mark" />
          <ProjectLinks
            entries={[entry]}
            name={projectLabel(task)}
            board={board}
            notify={actions.notify}
            disabled={Boolean(pending)}
          />
          <Icon name="chevron" />
          <TaskColumnSelect entry={entry} board={board} actions={actions} />
        </div>
        <div className="detail-title-row">
          {editing === 'title' ? (
            <InlineEditor
              task={task}
              field="title"
              actions={actions}
              onFinish={finishEdit}
              onPendingChange={setEditorPending}
              detail
            />
          ) : (
            <h2 id="detail-title" dir="auto" className="task-markdown">
              <TaskMarkdown
                text={task.title}
                title
                pending={task.titlePending}
              />
            </h2>
          )}
          <button
            type="button"
            className="icon-btn"
            id="detail-rename"
            title="Rename task"
            aria-label="Rename task"
            disabled={Boolean(pending)}
            onClick={() => startEdit('title')}
          >
            <Icon name="rename" />
          </button>
        </div>
        <div className="detail-tags">
          {task.codexGenerated && (
            <span className="auto-badge">
              <Sparkles className="icon" aria-hidden="true" />
              Automated
            </span>
          )}
          <CardTags task={task} disabled={!!pending} onFilter={close} />
          {open && (
            <TagPicker task={task} disabled={!!pending} location="detail" />
          )}
        </div>
        <TaskNote
          entry={entry}
          actions={actions}
          editing={editing === 'note'}
          onEdit={() => startEdit('note')}
          onFinish={finishEdit}
          onPendingChange={setEditorPending}
          disabled={Boolean(pending)}
          detail
        />
        <div className="detail-state">
          <StatusView entry={entry} board={board} pending={pending} />
          {Number.isNaN(date.getTime()) ? (
            <span>Saved task</span>
          ) : (
            <time
              dateTime={date.toISOString()}
              title={'Created ' + date.toLocaleString()}
            >
              {new Intl.DateTimeFormat(undefined, {
                month: 'short',
                day: 'numeric',
              }).format(date)}
            </time>
          )}
          {!taskIsDone(task) && (
            <AutoResolveControl
              task={task}
              board={board}
              actions={actions}
              location="detail"
              disabled={Boolean(pending)}
            />
          )}
        </div>
        {graph && (
          <section className="detail-graph" aria-label="Task connections">
            <button
              type="button"
              disabled={Boolean(pending || editing)}
              onClick={() => graph.show(entry)}
            >
              <Network size={15} className="graph-icon" aria-hidden="true" />
              Show in graph
            </button>
            {graph.parent && (
              <button
                type="button"
                disabled={Boolean(pending || editing)}
                onClick={() => graph.parent && graph.inspect(graph.parent)}
              >
                Created by <span dir="auto">{graph.parent.task.title}</span>
              </button>
            )}
            {graph.children.length > 0 && (
              <details>
                <summary>Created tasks ({graph.children.length})</summary>
                <div className="related-tasks">
                  {graph.children.map((child) => (
                    <button
                      key={entryKey(child)}
                      type="button"
                      disabled={Boolean(pending || editing)}
                      onClick={() => graph.inspect(child)}
                    >
                      <span dir="auto">{child.task.title}</span>
                      <StatusView entry={child} board={board} />
                    </button>
                  ))}
                </div>
              </details>
            )}
          </section>
        )}
        {status.attention && (
          <div className="attention-callout">
            <strong>{status.label}</strong>
            {task.attentionReason ||
              (isCodex(task) && /Waiting/.test(status.label)
                ? 'Open the chat in Codex to respond and continue this task.'
                : task.githubError || 'Review this task before continuing.')}
          </div>
        )}
        <AutoResolvePanel
          task={task}
          board={board}
          actions={actions}
          disabled={Boolean(pending)}
        />
        <div
          className="detail-tabs"
          role="tablist"
          aria-label="Task content"
          onKeyDown={(event) => {
            if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
              event.preventDefault();
              const next = tab === 'prompt' ? 'chat' : 'prompt';
              setTab(next);
              requestAnimationFrame(() =>
                document.getElementById(next + '-tab')?.focus(),
              );
            }
          }}
        >
          <button
            role="tab"
            id="prompt-tab"
            data-detail-tab="prompt"
            aria-selected={tab === 'prompt'}
            tabIndex={tab === 'prompt' ? 0 : -1}
            aria-controls="detail-content"
            disabled={Boolean(pending)}
            onClick={() => setTab('prompt')}
          >
            Details
          </button>
          <button
            role="tab"
            id="chat-tab"
            data-detail-tab="chat"
            aria-selected={tab === 'chat'}
            tabIndex={tab === 'chat' ? 0 : -1}
            aria-controls="detail-content"
            disabled={Boolean(pending)}
            onClick={() => setTab('chat')}
          >
            Read chat
          </button>
        </div>
        <div
          id="detail-content"
          role="tabpanel"
          aria-labelledby={tab + '-tab'}
          aria-busy={loading}
        >
          {notice && (
            <p className="prompt-content" role="status">
              {notice}
            </p>
          )}
          {blocked ? (
            <p className="prompt-content" role="status">
              {blocked}
            </p>
          ) : failure ? (
            <>
              <p className="form-error" role="alert">
                {failure}
              </p>
              <button
                className="btn"
                id="detail-retry"
                disabled={Boolean(pending) || loading}
                onClick={() => {
                  if (content.isError) void content.refetch();
                  else updateContent.mutate(false);
                }}
              >
                Try again
              </button>
            </>
          ) : !content.data ? (
            <p className="prompt-content" role="status">
              Loading task content…
            </p>
          ) : tab === 'prompt' ? (
            <>
              <h3 className="content-label">Latest saved request</h3>
              <div className="prompt-content markdown">
                <TaskMarkdown
                  text={
                    [...content.data.messages]
                      .reverse()
                      .find((message) => message.role === 'You')?.text ||
                    'No saved request was found.'
                  }
                />
              </div>
            </>
          ) : (
            <>
              <div className="chat-controls">
                <a
                  className="link-control"
                  href={
                    pending
                      ? undefined
                      : '/chats/' + encodeURIComponent(task.id)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-disabled={Boolean(pending) || undefined}
                  tabIndex={pending ? -1 : undefined}
                >
                  Open full transcript <Icon name="open" />
                </a>
                <button
                  className="btn quiet"
                  id="detail-refresh"
                  disabled={Boolean(pending) || loading}
                  onClick={() => updateContent.mutate(false)}
                >
                  Refresh chat
                </button>
              </div>
              {content.data.nextCursor && (
                <button
                  className="btn"
                  id="detail-older"
                  disabled={Boolean(pending) || loading}
                  onClick={() => updateContent.mutate(true)}
                >
                  {loading ? 'Loading…' : 'Load earlier messages'}
                </button>
              )}
              <ol className="chat-messages">
                {content.data.messages.map((message, index) => (
                  <li
                    className="chat-message"
                    data-role={message.role}
                    key={index}
                  >
                    <h3>{message.role}</h3>
                    <div className="markdown">
                      <TaskMarkdown text={message.text} />
                    </div>
                  </li>
                ))}
              </ol>
              {!content.data.messages.length && (
                <p className="prompt-content">No saved messages were found.</p>
              )}
            </>
          )}
        </div>
        <section className="detail-section">
          <h3>Details</h3>
          <div className="property">
            <span>{isCodex(task) ? 'Codex instance' : 'Agent profile'}</span>
            <strong>{instanceName(board, task)}</strong>
          </div>
          <div className="property">
            <span>Environment</span>
            <strong>{environmentName(task.environmentId)}</strong>
          </div>
          {!isCodex(task) && (
            <>
              <div className="property">
                <span>Harness</span>
                <strong>{harnessNames[task.harness!]}</strong>
              </div>
              <div className="property">
                <span>Source status</span>
                <strong>{statusLabels[task.sourceStatus ?? 'unknown']}</strong>
              </div>
              <div className="property">
                <span>Session ID</span>
                <strong>{task.nativeId || 'Unknown'}</strong>
              </div>
              {['format', 'version', 'state'].map((key) => {
                const value = task.sourceMetadata?.[key];
                return typeof value === 'string' ||
                  typeof value === 'number' ? (
                  <div className="property" key={key}>
                    <span>Source {key}</span>
                    <strong>{value}</strong>
                  </div>
                ) : null;
              })}
            </>
          )}
          <div className="property">
            <span>Project</span>
            <strong>
              <ProjectLinks
                entries={[entry]}
                name={projectLabel(task)}
                board={board}
                notify={actions.notify}
                disabled={Boolean(pending)}
              />
            </strong>
          </div>
          {(task.projectFolder || task.cwd) && (
            <div className="property">
              <span>Folder</span>
              <strong>{task.projectFolder || task.cwd}</strong>
            </div>
          )}
          {task.branch && (
            <div className="property">
              <span>Branch</span>
              <strong>{task.branch}</strong>
            </div>
          )}
          {isCodex(task) && (
            <div className="property">
              <span>Pull request</span>
              <button
                className="link-control"
                id="detail-link-pr"
                disabled={Boolean(pending)}
                onClick={() => link()}
              >
                <Icon
                  name={
                    !task.pull
                      ? 'link'
                      : task.pullState === 'merged'
                        ? 'merge'
                        : 'pr'
                  }
                />
                {task.pull
                  ? '#' + task.pull.number + ' · Change PR'
                  : 'Link a pull request'}
              </button>
            </div>
          )}
          {task.pull && (
            <div className="property">
              <span>PR status</span>
              <a
                href={pending ? undefined : task.pull.url}
                target="_blank"
                rel="noopener noreferrer"
                className="link-control"
                aria-disabled={Boolean(pending) || undefined}
                tabIndex={pending ? -1 : undefined}
              >
                {!isCodex(task) && '#' + task.pull.number + ' · '}
                {task.pullState || (isCodex(task) ? 'Checking…' : 'Open link')}
                <Icon name="open" />
              </a>
            </div>
          )}
        </section>
        {isCodex(task) &&
          !task.pull &&
          Boolean(task.pullSuggestions?.length) && (
            <section className="detail-section pull-suggestions">
              <h3>PRs mentioned in this chat</h3>
              <p className="pull-suggestions-note">
                These links are references. Link a PR only if it belongs to this
                task.
              </p>
              {task.pullSuggestions?.map((suggestion) => (
                <div className="property pull-suggestion" key={suggestion.url}>
                  <a
                    className="link-control"
                    href={pending ? undefined : suggestion.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-disabled={Boolean(pending) || undefined}
                    tabIndex={pending ? -1 : undefined}
                    aria-label={
                      'View ' +
                      suggestion.repository +
                      ' PR #' +
                      suggestion.number +
                      ' on GitHub'
                    }
                  >
                    {suggestion.repository} #{suggestion.number}
                  </a>
                  <button
                    type="button"
                    className="btn quiet"
                    disabled={Boolean(pending)}
                    aria-label={
                      'Link ' +
                      suggestion.repository +
                      ' PR #' +
                      suggestion.number +
                      ' to this task'
                    }
                    onClick={() => link(suggestion.url)}
                  >
                    Link PR #{suggestion.number}
                  </button>
                </div>
              ))}
            </section>
          )}
        <TaskMoveError task={task} actions={actions} />
        <PendingFeedback pending={pending} />
      </div>
      <footer
        ref={footer}
        className="drawer-actions"
        id="detail-actions"
        data-task-pending={pending?.lane}
        aria-busy={pending ? true : undefined}
        tabIndex={pending ? -1 : undefined}
        onClickCapture={(event) => capturePending(pending, event)}
        onAuxClickCapture={(event) => capturePending(pending, event)}
        onKeyDownCapture={(event) => capturePending(pending, event)}
      >
        <TerminalButton
          entry={entry}
          actions={actions}
          disabled={Boolean(pending)}
          detail
        />
        <>
          {!taskIsDone(task) && (
            <TaskMoveButton
              entry={entry}
              board={board}
              actions={actions}
              container={footer}
            />
          )}
          <button
            type="button"
            id="detail-done"
            className="btn"
            disabled={Boolean(pending)}
            onClick={() => {
              void actions.moveTask(
                task,
                taskIsDone(task) ? 'open' : 'resolved',
              );
            }}
          >
            <Icon name={taskIsDone(task) ? 'undo' : 'check'} />
            {taskIsDone(task) ? 'Move to Open' : 'Mark resolved'}
          </button>
        </>
        {chatTarget(task) && (
          <CodexLink
            className="btn primary"
            id="detail-open-codex"
            url={task.openUrl}
            notify={actions.notify}
            disabled={Boolean(pending)}
          >
            Open in {harnessNames[task.harness ?? 'codex']}
            <Icon name={isCodex(task) ? 'chatgpt' : 'open'} />
          </CodexLink>
        )}
      </footer>
      {isCodex(task) && (
        <PullLinkDialog
          entry={entry}
          open={linkOpen}
          onClose={() => setLinkOpen(false)}
          actions={actions}
          suggestedUrl={suggestedUrl}
        />
      )}
    </>
  );
}
function PullLinkDialog({
  entry,
  open,
  onClose,
  actions,
  suggestedUrl,
}: {
  entry: TaskEntry;
  open: boolean;
  onClose: () => void;
  actions: TaskActions;
  suggestedUrl?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (url: string | null) => actions.linkPull(entry.task, url),
    onSuccess: onClose,
    onError: (failure) =>
      setError(
        failure instanceof Error
          ? failure.message
          : 'The PR link could not be saved.',
      ),
  });
  useNativeDialog(dialog, open, onClose, () => !mutation.isPending);
  useEffect(() => {
    if (open) {
      setValue(suggestedUrl || entry.task.pull?.url || '');
      setError('');
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [open, entry.task.id, suggestedUrl]);
  return (
    <dialog ref={dialog} id="link-dialog" aria-labelledby="dialog-title">
      <form
        id="link-form"
        aria-busy={mutation.isPending || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (!mutation.isPending) {
            setError('');
            mutation.mutate(value.trim());
          }
        }}
      >
        <h2 id="dialog-title">
          {entry.task.pull ? 'Change pull request' : 'Link a pull request'}
        </h2>
        <p id="dialog-task" dir="auto">
          {entry.task.title}
        </p>
        <label htmlFor="pull-url">Pull request URL</label>
        <input
          ref={input}
          id="pull-url"
          name="url"
          type="url"
          placeholder="https://github.com/owner/repo/pull/42"
          required
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <p id="link-error" role="alert" hidden={!error}>
          {error}
        </p>
        <div className="dialog-actions">
          <button
            type="button"
            id="auto-link"
            className="text-button"
            hidden={!entry.task.pull}
            disabled={mutation.isPending}
            onClick={() => {
              setError('');
              mutation.mutate(null);
            }}
          >
            Use automatic matching
          </button>
          <button
            type="button"
            id="cancel"
            disabled={mutation.isPending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={mutation.isPending}
          >
            Save PR link
          </button>
        </div>
      </form>
    </dialog>
  );
}
