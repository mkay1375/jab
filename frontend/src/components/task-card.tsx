import { harnessNames, isCodex } from '../lib/agents.ts';
import { AgentMark } from './agent-mark.tsx';
import { DateStamp } from './date-filter.tsx';
import type { DateRange } from '../lib/task-dates.ts';
import { replaceEqualDeep } from '@tanstack/react-query';
import { Tooltip } from '@base-ui/react/tooltip';
import { Sparkles } from 'lucide-react';
import {
  ColumnMarker,
  TaskGrip,
  TaskColumnSelect,
  TaskMoveButton,
} from './task-column.tsx';
import { getColumns } from '../lib/columns.ts';
import './task-column.css';
import './card-actions.css';
import { CardTags, TagPicker } from './task-tags.tsx';
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { taskClickActions } from '../../../public/card-click.js';
import { useTaskTextMotion } from '../lib/card-motion.ts';
import type { RuntimeMotion } from '../lib/runtime-motion.ts';
import { projectLabel } from '../../../public/board-model.js';
import type {
  BoardSnapshot,
  CardClickPreference,
  RuntimeIndicatorPreference,
  TaskEntry,
} from '../lib/types.ts';
import { type EditField, type TaskActions } from '../lib/task-actions.ts';
import { ChildThreads } from './child-threads.tsx';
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
  TaskRuntime,
  StatusView,
  TaskMarkdown,
  TaskMoveError,
  TaskNote,
  taskIsDone,
  TerminalButton,
  usePendingFocus,
} from './task-shared.tsx';

export interface TaskSurfaceProps {
  dateField?: DateRange['field'];
  entry: TaskEntry;
  board: BoardSnapshot;
  cardClick: CardClickPreference;
  runtimeIndicator?: RuntimeIndicatorPreference;
  runtimeMotion?: RuntimeMotion;
  actions: TaskActions;
  onOpenDetails: (entry: TaskEntry) => void;
  onEditingChange?: (active: boolean) => void;
  highlight?: { kind: 'complete' | 'attention'; startedAt: number };
}
export function TaskOpen({
  entry,
  action,
  className,
  children,
  actions,
  onOpenDetails,
  disabled = false,
  primary = false,
}: {
  entry: TaskEntry;
  action: 'codex' | 'details';
  className: string;
  children: ReactNode;
  actions: TaskActions;
  onOpenDetails: (entry: TaskEntry) => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  const key = entryKey(entry);
  const label =
    action === 'codex'
      ? 'Open in ' + harnessNames[entry.task.harness ?? 'codex']
      : 'Open details';
  const props = {
    className,
    title: label,
    'aria-label':
      label +
      ': ' +
      (entry.task.titlePending ? 'Waiting for a title' : entry.task.title),
    'data-task-focus-key': key,
    'data-task-focus-role': primary ? className : 'alternate',
    'data-task-focus-action': action,
    'data-task-open': primary ? key : undefined,
  };
  return action === 'codex' ? (
    <CodexLink
      {...props}
      url={entry.task.openUrl}
      notify={actions.notify}
      disabled={disabled}
    >
      {children}
    </CodexLink>
  ) : (
    <button
      {...props}
      type="button"
      disabled={disabled}
      data-detail={key}
      onClick={() => onOpenDetails(entry)}
    >
      {children}
    </button>
  );
}
function beginEditing(onEdit: () => void) {
  const active = document.querySelector<HTMLTextAreaElement>(
    '.task-inline-editor textarea',
  );
  if (active) {
    active.focus();
    return;
  }
  onEdit();
}
function OriginIcon({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen} disabled={disabled}>
      <Tooltip.Trigger
        className="origin-icon"
        aria-label="Codex-generated chat"
        disabled={disabled}
        delay={150}
        closeOnClick={false}
        onClick={() => setOpen(true)}
      >
        <Sparkles className="icon" aria-hidden="true" />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner
          side="right"
          sideOffset={7}
          className="origin-positioner"
        >
          <Tooltip.Popup role="tooltip" className="origin-tooltip">
            Codex-generated chat
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

// A snapshot also includes unrelated tasks, sync timestamps and layout settings.
// Compare the data consumed by this row. Clocks and tag controls subscribe separately.
function sameSurface(a: TaskSurfaceProps, b: TaskSurfaceProps) {
  const id = a.entry.task.id;
  const left = a.actions;
  const right = b.actions;
  return (
    a.dateField === b.dateField &&
    a.cardClick === b.cardClick &&
    a.runtimeIndicator === b.runtimeIndicator &&
    a.runtimeMotion === b.runtimeMotion &&
    a.highlight === b.highlight &&
    a.onOpenDetails === b.onOpenDetails &&
    a.onEditingChange === b.onEditingChange &&
    a.board.instances === b.board.instances &&
    a.board.columns === b.board.columns &&
    a.board.autoResolve === b.board.autoResolve &&
    left.pending.get(id) === right.pending.get(id) &&
    left.moveErrors.get(id) === right.moveErrors.get(id) &&
    left.autoPending.has(id) === right.autoPending.has(id) &&
    left.cancelPending.has(id) === right.cancelPending.has(id) &&
    left.terminalPending.has(id) === right.terminalPending.has(id) &&
    left.notify === right.notify &&
    left.moveTask === right.moveTask &&
    left.editTask === right.editTask &&
    left.openTerminal === right.openTerminal &&
    left.setAutoResolve === right.setAutoResolve &&
    left.cancelAutoResolve === right.cancelAutoResolve &&
    replaceEqualDeep(a.entry, b.entry) === a.entry
  );
}

export const TaskCard = memo(function TaskCard({
  dateField,
  runtimeIndicator = 'bar',
  runtimeMotion,
  entry,
  board,
  cardClick,
  actions,
  onOpenDetails,
  onEditingChange,
  highlight,
}: TaskSurfaceProps) {
  const { task, status } = entry;
  const highlightDelay = useMemo(
    () =>
      highlight
        ? '-' + Math.max(0, performance.now() - highlight.startedAt) + 'ms'
        : undefined,
    [highlight?.startedAt],
  );
  const key = entryKey(entry);
  const pending = actions.pending.get(task.id);
  const root = useRef<HTMLLIElement>(null);
  useTaskTextMotion(
    root,
    String(task.titlePending) + ':' + task.title,
    task.note,
  );
  const { primary, alternate } = taskClickActions(entry, cardClick) as {
    primary: 'codex' | 'details';
    alternate: 'codex' | 'details' | null;
  };
  const name = instanceName(board, task);
  const [editing, setEditing] = useState<EditField | null>(null);
  const editingCallback = useRef(onEditingChange);
  editingCallback.current = onEditingChange;
  useEffect(() => {
    editingCallback.current?.(Boolean(editing));
    return () => {
      if (editing) editingCallback.current?.(false);
    };
  }, [editing]);
  usePendingFocus(root, pending);
  const finishEdit = () => {
    setEditing(null);
    requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLButtonElement>(
          editing === 'title' ? '[data-rename]' : '[data-note]',
        )
        ?.focus({ preventScroll: true }),
    );
  };
  return (
    <li
      ref={root}
      className={
        'task-card' + (highlight ? ' task-highlight-' + highlight.kind : '')
      }
      data-highlight-key={key}
      data-highlight-started-at={highlight?.startedAt}
      style={
        highlight
          ? {
              animationDelay: `calc(${highlightDelay} + var(--runtime-handoff, 0ms))`,
            }
          : undefined
      }
      data-drag-task={key}
      role="group"
      aria-roledescription="draggable task"
      aria-describedby="card-drag-help"
      aria-labelledby={'card-title-' + encodeURIComponent(key)}
      data-task-pending={pending?.lane}
      aria-busy={pending ? true : undefined}
      tabIndex={pending ? -1 : undefined}
      onClickCapture={(event) => capturePending(pending, event)}
      onAuxClickCapture={(event) => capturePending(pending, event)}
      onDoubleClickCapture={(event) => capturePending(pending, event)}
      onDragStartCapture={(event) => capturePending(pending, event)}
      onKeyDownCapture={(event) => capturePending(pending, event)}
      onClick={(event) => {
        if (
          !(event.target as Element).closest(
            'a,button,input,textarea,select,label,form,[role="button"]',
          )
        ) {
          root.current?.querySelector<HTMLElement>('.card-open')?.click();
        }
      }}
    >
      <div className="card-top-row">
        <TaskOpen
          entry={entry}
          action={primary}
          className="card-open"
          actions={actions}
          onOpenDetails={onOpenDetails}
          disabled={Boolean(pending)}
          primary
        >
          <div className="card-context">
            <span className="instance">
              <AgentMark harness={task.harness} />
              {name}
              {dateField && <DateStamp entry={entry} field={dateField} />}
            </span>
          </div>
        </TaskOpen>
        {task.codexGenerated && <OriginIcon disabled={!!pending} />}
        <TagPicker task={task} disabled={!!pending} />
        <ChildThreads entry={entry} board={board} actions={actions} />
        {!taskIsDone(task) && (
          <AutoResolveControl
            task={task}
            board={board}
            actions={actions}
            disabled={Boolean(pending)}
            reset={false}
          />
        )}
        <TaskGrip entry={entry} board={board} actions={actions} />
      </div>
      <div className="card-title-row">
        {editing === 'title' ? (
          <InlineEditor
            task={task}
            field="title"
            actions={actions}
            onFinish={finishEdit}
          />
        ) : (
          <h3 dir="auto" id={'card-title-' + encodeURIComponent(key)}>
            <TaskOpen
              entry={entry}
              action={primary}
              className="task-title-open task-markdown"
              actions={actions}
              onOpenDetails={onOpenDetails}
              disabled={Boolean(pending)}
              primary
            >
              <TaskMarkdown
                text={task.title}
                title
                pending={task.titlePending}
              />
            </TaskOpen>
          </h3>
        )}
        <button
          type="button"
          className="icon-btn"
          data-rename={key}
          data-task-focus-key={key}
          data-task-focus-role="rename"
          title="Rename task"
          aria-label={'Rename task: ' + task.title}
          disabled={Boolean(pending)}
          onClick={() => beginEditing(() => setEditing('title'))}
        >
          <Icon name="rename" />
        </button>
        <button
          type="button"
          className={
            'icon-btn task-note-toggle' + (task.note ? ' has-note' : '')
          }
          data-note={key}
          data-task-focus-key={key}
          data-task-focus-role="note"
          title={task.note ? 'Edit note' : 'Add note'}
          aria-label={(task.note ? 'Edit note: ' : 'Add note: ') + task.title}
          aria-expanded={editing === 'note'}
          disabled={Boolean(pending)}
          onClick={() => beginEditing(() => setEditing('note'))}
        >
          <Icon name={task.note ? 'note' : 'note-add'} />
        </button>
      </div>
      <CardTags task={task} disabled={!!pending} />
      <TaskNote
        entry={entry}
        actions={actions}
        editing={editing === 'note'}
        onEdit={() => beginEditing(() => setEditing('note'))}
        onFinish={finishEdit}
        hidden={!task.note}
        disabled={Boolean(pending)}
      />
      <div className="card-footer">
        <StatusView entry={entry} board={board} pending={pending} />
        {task.pull && (
          <a
            className="pr-number"
            href={pending ? undefined : task.pull.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={'Open PR #' + task.pull.number + ': ' + task.title}
            title={task.pullTitle || 'Open PR #' + task.pull.number}
            aria-disabled={Boolean(pending) || undefined}
            tabIndex={pending ? -1 : undefined}
          >
            <Icon name={task.pullState === 'merged' ? 'merge' : 'pr'} />#
            {task.pull.number}
          </a>
        )}
        <div className="card-actions">
          {alternate === 'details' && (
            <TaskOpen
              entry={entry}
              action="details"
              className="icon-btn open-details-button"
              actions={actions}
              onOpenDetails={onOpenDetails}
              disabled={Boolean(pending)}
            >
              <Icon name="details" />
            </TaskOpen>
          )}
          <TerminalButton
            entry={entry}
            actions={actions}
            disabled={Boolean(pending)}
          />
          {alternate === 'codex' && (
            <TaskOpen
              entry={entry}
              action="codex"
              className="icon-btn open-codex-link"
              actions={actions}
              onOpenDetails={onOpenDetails}
              disabled={Boolean(pending)}
            >
              <Icon name={isCodex(task) ? 'chatgpt' : 'open'} />
            </TaskOpen>
          )}
          <span className="card-action-separator" aria-hidden="true" />
          {!taskIsDone(task) && (
            <TaskMoveButton entry={entry} board={board} actions={actions} />
          )}
          <button
            type="button"
            className="icon-btn mark-done-button"
            data-done={task.id}
            disabled={Boolean(pending)}
            title={taskIsDone(task) ? 'Move to Open' : 'Mark as resolved'}
            aria-label={
              (taskIsDone(task) ? 'Move to Open: ' : 'Mark as resolved: ') +
              task.title
            }
            onClick={() => {
              void actions.moveTask(
                task,
                taskIsDone(task) ? 'open' : 'resolved',
                'done',
              );
            }}
          >
            <Icon name={taskIsDone(task) ? 'undo' : 'check'} />
          </button>
        </div>
      </div>
      {status.attention && (
        <button
          className="attention-strip"
          data-detail={key}
          aria-label={'Review task: ' + task.title}
          disabled={Boolean(pending)}
          onClick={() => onOpenDetails(entry)}
        >
          <span>
            {/approval/.test(status.label)
              ? 'Review request'
              : /input/.test(status.label)
                ? 'View question'
                : 'Review task'}
          </span>
          <Icon name="chevron" />
        </button>
      )}
      <>
        <AutoResolvePanel
          task={task}
          board={board}
          actions={actions}
          disabled={Boolean(pending)}
        />
        <TaskMoveError task={task} actions={actions} />
        <PendingFeedback pending={pending} rail />
        {runtimeIndicator !== 'off' && (
          <TaskRuntime
            task={task}
            board={board}
            mode={runtimeIndicator}
            motion={runtimeMotion}
          />
        )}
      </>
    </li>
  );
}, sameSurface);

export const TaskListEntry = memo(function TaskListEntry({
  dateField,
  entry,
  board,
  cardClick,
  actions,
  onOpenDetails,
  highlight,
}: TaskSurfaceProps) {
  const highlightDelay = useMemo(
    () =>
      highlight
        ? '-' + Math.max(0, performance.now() - highlight.startedAt) + 'ms'
        : undefined,
    [highlight?.startedAt],
  );
  const { task } = entry;
  const pending = actions.pending.get(task.id);
  const root = useRef<HTMLDivElement>(null);
  usePendingFocus(root, pending);
  const choices = taskClickActions(entry, cardClick) as {
    primary: 'codex' | 'details';
    alternate: 'codex' | 'details' | null;
  };
  return (
    <div
      ref={root}
      className="list-entry"
      data-task-pending-key={entryKey(entry)}
      data-task-pending={pending?.lane}
      aria-busy={pending ? true : undefined}
      tabIndex={pending ? -1 : undefined}
      onClickCapture={(event) => capturePending(pending, event)}
      onAuxClickCapture={(event) => capturePending(pending, event)}
      onDoubleClickCapture={(event) => capturePending(pending, event)}
      onKeyDownCapture={(event) => capturePending(pending, event)}
    >
      <div className="list-task-row">
        <div
          className={
            'list-row' + (highlight ? ' task-highlight-' + highlight.kind : '')
          }
          data-highlight-key={entryKey(entry)}
          data-highlight-started-at={highlight?.startedAt}
          style={highlight ? { animationDelay: highlightDelay } : undefined}
          onClick={(event) => {
            if (!(event.target as Element).closest('a,button,select,option'))
              event.currentTarget
                .querySelector<HTMLElement>('.list-task')
                ?.click();
          }}
        >
          <div className="list-title">
            <TaskOpen
              entry={entry}
              action={choices.primary}
              className="list-task"
              actions={actions}
              onOpenDetails={onOpenDetails}
              disabled={Boolean(pending)}
              primary
            >
              <ColumnMarker
                column={
                  getColumns(board).find((c) => c.id === entry.lane) ?? {
                    id: entry.lane,
                    name: entry.lane,
                  }
                }
              />
              <span>
                <strong className="task-markdown" dir="auto">
                  <TaskMarkdown
                    text={task.title}
                    title
                    pending={task.titlePending}
                  />
                </strong>
              </span>
            </TaskOpen>
            <div className="list-column-row">
              <TaskColumnSelect entry={entry} board={board} actions={actions} />
              {task.codexGenerated && <OriginIcon disabled={!!pending} />}
              {task.pull && <small>· PR #{task.pull.number}</small>}
              {dateField && <DateStamp entry={entry} field={dateField} />}
            </div>
            <CardTags task={task} disabled={!!pending} />
          </div>
          <span className="list-project">
            <ProjectLinks
              entries={[entry]}
              name={projectLabel(task)}
              board={board}
              notify={actions.notify}
              disabled={Boolean(pending)}
            />
          </span>
          <StatusView entry={entry} board={board} pending={pending} />
          <span className="list-instance">{instanceName(board, task)}</span>
        </div>
        <TagPicker task={task} disabled={!!pending} location="list" />
        <ChildThreads entry={entry} board={board} actions={actions} />
        {choices.alternate && (
          <TaskOpen
            entry={entry}
            action={choices.alternate}
            className={
              'icon-btn ' +
              (choices.alternate === 'codex'
                ? 'open-codex-link'
                : 'open-details-button')
            }
            actions={actions}
            onOpenDetails={onOpenDetails}
            disabled={Boolean(pending)}
          >
            <Icon
              name={
                choices.alternate === 'details'
                  ? 'details'
                  : isCodex(task)
                    ? 'chatgpt'
                    : 'open'
              }
            />
          </TaskOpen>
        )}
        <TerminalButton
          entry={entry}
          actions={actions}
          disabled={Boolean(pending)}
        />
        {!taskIsDone(task) && (
          <AutoResolveControl
            task={task}
            board={board}
            actions={actions}
            location="list"
            disabled={Boolean(pending)}
          />
        )}
      </div>
      <>
        <AutoResolvePanel
          task={task}
          board={board}
          actions={actions}
          disabled={Boolean(pending)}
        />
        <TaskMoveError task={task} actions={actions} />
        <PendingFeedback pending={pending} rail />
      </>
    </div>
  );
}, sameSurface);
