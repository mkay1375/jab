import { useEffect, useState } from 'react';
import { StickyNote, Trash2 } from 'lucide-react';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { useClock } from './task-shared.tsx';
import { useTodos, destination, unavailable } from './todo-dialog.tsx';
import { groupProjects, formatTimeAgo } from '../../../public/board-model.js';
import type { Todo } from '../lib/types.ts';
import type {
  useColumnLayout,
  useProjectCollapse,
} from '../lib/board-state.ts';
import './todo-lane.css';

type Props = Parameters<typeof useTodos>[0] & {
  rows: Todo[];
  columns: Pick<ReturnType<typeof useColumnLayout>, 'collapsed' | 'toggle'>;
  projects: ReturnType<typeof useProjectCollapse>;
};
function DraftCard({
  todo,
  board,
  actions,
  now,
}: {
  todo: Todo;
  board: Props['board'];
  actions: ReturnType<typeof useTodos>;
  now: number;
}) {
  const { busy, supported } = actions;
  const instances = board.instances;
  const heading = todo.title || todo.preview || 'Untitled Todo';
  const edit = () => void actions.edit(todo);
  const remove = () => actions.remove(todo);
  const onOpen = () => void actions.change('open', todo);
  const onStart = () =>
    void actions.change(draft ? 'send' : created ? 'queue' : 'wake', todo);
  const instance = instances.find((row) => row.id === todo.instanceId);
  const reason = unavailable(instance, supported);
  const draft = todo.status === 'draft';
  const created = todo.status === 'created';
  const queued = todo.status === 'queued';
  // Restored queues are actionable immediately. A fresh queue often disappears
  // on the next board refresh as Codex starts the chat.
  const [showQueue, setShowQueue] = useState(queued);
  useEffect(() => {
    if (!queued || todo.error) {
      setShowQueue(queued);
      return;
    }
    if (showQueue) return;
    const timer = window.setTimeout(() => setShowQueue(true), 2500);
    return () => window.clearTimeout(timer);
  }, [queued, showQueue, todo.error]);
  const sending =
    todo.status === 'sending' || (queued && !showQueue && !todo.error);
  const inspect = draft ? 'Edit Todo' : 'View Todo';

  const name = instance ? destination(instance, instances) : 'Removed instance';
  return (
    <li
      className="task-card draft-card"
      aria-label={heading}
      onClick={(e) => {
        if (!busy && !(e.target as Element).closest('button')) edit();
      }}
    >
      <div className="card-top-row">
        <div className="card-open" title={name + ' · ' + todo.cwd}>
          <div className="card-context">
            <span className="instance">
              <span className="instance-letter">{name[0]}</span>
              {name}
            </span>
          </div>
        </div>
        <button
          className="icon-btn"
          title={inspect}
          aria-label={inspect + ': ' + heading}
          disabled={busy}
          onClick={edit}
        >
          <Icon name={draft ? 'rename' : 'note'} />
        </button>
        <button
          className="icon-btn remove-draft"
          title="Delete Todo"
          aria-label={'Delete Todo: ' + heading}
          disabled={busy || sending}
          onClick={remove}
        >
          <Trash2 className="icon" aria-hidden="true" />
        </button>
      </div>
      <div className="card-title-row">
        <h3>
          <button
            type="button"
            className="task-title-open"
            dir="auto"
            disabled={busy}
            onClick={edit}
          >
            {heading}
          </button>
        </h3>
      </div>
      {todo.note && (
        <div className="draft-note" title="Note">
          <StickyNote className="icon" aria-hidden="true" />
          <span dir="auto">{todo.note}</span>
        </div>
      )}

      <div className="draft-bottom">
        {draft && (
          <span className="status">
            Draft{todo.savedAt ? ' · ' + formatTimeAgo(todo.savedAt, now) : ''}
          </span>
        )}
        {todo.openUrl && !draft && !sending && !reason && (
          <Button
            disabled={busy}
            onClick={onOpen}
            aria-label="Open in Codex"
            title="Open in Codex"
          >
            Open in Codex
            <Icon name="open" />
          </Button>
        )}
        {todo.status !== 'review' && (
          <Button
            className="todo-start"
            title={
              draft ? 'Start in Codex · ' + name + ' · ' + todo.cwd : undefined
            }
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
      {created && (
        <p role="status">
          Codex created the chat. Queue the prompt to start it in that same
          chat.
        </p>
      )}
      {queued && !sending && (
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

export function TodoLane({ rows, columns, projects, ...props }: Props) {
  const actions = useTodos(props);
  const { board } = props;
  const collapsed = columns.collapsed.has('todo');
  const now = useClock(!collapsed && !!rows.length, 30000);
  const groups = groupProjects(rows.map((task) => ({ task }))) as {
    key: string;
    name: string;
    entries: { task: Todo }[];
  }[];
  const title = (collapsed ? 'Expand' : 'Collapse') + ' Todo';
  return (
    <section
      className={'lane first-visible' + (collapsed ? ' column-collapsed' : '')}
      id="lane-todo"
      aria-labelledby="todo-title"
    >
      <header className="lane-header">
        <h2 className="column-heading" id="todo-title">
          <button
            className="column-toggle"
            onClick={() => columns.toggle('todo')}
            aria-controls="lane-todo-body"
            aria-expanded={!collapsed}
            title={title}
            aria-label={title + ', ' + rows.length + ' Todos'}
          >
            <div className="lane-heading">
              <span className="lane-symbol todo" aria-hidden="true" />
              <span className="column-name">Todo</span>
              <span className="lane-count" id="todo-count">
                {rows.length}
              </span>
            </div>
            <span className="column-glyph" aria-hidden="true">
              <svg className="icon" viewBox="0 0 24 24">
                <path d="m8 7 5 5-5 5M17 5v14" />
              </svg>
            </span>
          </button>
        </h2>
        {!collapsed && (
          <button
            className="new-draft"
            title="New Todo"
            aria-label="New Todo"
            aria-haspopup="dialog"
            disabled={actions.busy}
            onClick={actions.create}
          >
            <Icon name="plus" />
          </button>
        )}
      </header>
      <div id="lane-todo-body" className="column-body" hidden={collapsed}>
        <ul className="tasks" id="todo" aria-label="Todos">
          {groups.map((group) => {
            const folded = projects.isCollapsed('todo', group.key);
            const id = 'todo-group-' + encodeURIComponent(group.key);
            return (
              <li
                key={group.key}
                className={'group' + (folded ? ' project-collapsed' : '')}
              >
                <h3 className="group-header" title={group.key}>
                  <button
                    className="project-collapse"
                    aria-label={(folded ? 'Expand ' : 'Collapse ') + group.name}
                    aria-expanded={!folded}
                    aria-controls={id}
                    onClick={() => projects.toggle('todo', group.key)}
                  >
                    <Icon name="chevron" />
                  </button>
                  <Icon name="folder" />
                  <span>
                    {group.name}
                    {groups.some(
                      (other) =>
                        other.key !== group.key && other.name === group.name,
                    ) && (
                      <span className="todo-folder">
                        {group.entries[0].task.cwd}
                      </span>
                    )}
                  </span>
                  <small>{group.entries.length}</small>
                </h3>
                <div className="project-content">
                  <ul className="project-tasks" id={id}>
                    {group.entries.map(({ task }) => (
                      <DraftCard
                        key={task.id}
                        todo={
                          actions.busy && actions.started === task.id
                            ? { ...task, status: 'sending' }
                            : task
                        }
                        board={board}
                        actions={actions}
                        now={now}
                      />
                    ))}
                  </ul>
                </div>
              </li>
            );
          })}
          {!rows.length && (
            <li className="empty-drafts">
              {board.drafts?.length ? 'No matching Todos.' : 'No saved Todos.'}
            </li>
          )}
        </ul>
      </div>
      {actions.modal}
    </section>
  );
}
