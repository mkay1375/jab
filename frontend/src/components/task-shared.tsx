import { isCodex, harnessNames } from '../lib/agents.ts';
import {
  Fragment,
  memo,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  activityChangedAt,
  formatRunningTime,
  formatTimeAgo,
  isDone,
  projectLaunchTargets,
  runningStartedAt,
  taskAutoResolveDefault,
  taskAutoResolveEnabled,
} from '../../../public/board-model.js';
import { post, request } from '../lib/api.ts';
import { laneName } from '../lib/columns.ts';
import {
  type EditField,
  type Notify,
  type TaskActions,
} from '../lib/task-actions.ts';
import type {
  BoardSnapshot,
  PendingTaskAction,
  RuntimeIndicatorPreference,
  Task,
  TaskEntry,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { RuntimeIndicator } from './runtime-indicator.tsx';
import type { RuntimeMotion } from '../lib/runtime-motion.ts';
import { Button } from './ui/button.tsx';

export const entryKey = (entry: TaskEntry) => entry.kind + ':' + entry.task.id;
export const instanceName = (board: BoardSnapshot, task: Task) => {
  const instance = board.instances.find((row) => row.id === task.instanceId);
  if (!isCodex(task))
    return (
      harnessNames[task.harness!] +
      ' · ' +
      (instance?.name || 'Removed profile')
    );
  if (!instance) return 'Removed instance';
  return instance.distro
    ? `WSL · ${instance.distro} · ${instance.name}`
    : instance.name;
};
export const taskIsDone = (task: Task) => isDone(task);
const codexPending = new Set<string>();

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hProperties?: Record<string, unknown> };
}
const directionalBlocks = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'listItem',
  'tableCell',
]);
function prepareTaskMarkdown() {
  return (node: MarkdownNode) => {
    const visit = (parent: MarkdownNode) => {
      if (!parent.children) return;
      parent.children = parent.children.flatMap((child) => {
        if (child.type === 'html') child = { type: 'text', value: child.value };
        if (child.type === 'text') {
          return (child.value || '')
            .replace(/\u2060/g, '')
            .split('\n')
            .flatMap((value, index) =>
              index
                ? [{ type: 'break' }, { type: 'text', value }]
                : [{ type: 'text', value }],
            );
        }
        // Resolve each block independently so a reply can switch languages.
        if (directionalBlocks.has(child.type)) {
          child.data ??= {};
          child.data.hProperties ??= {};
          child.data.hProperties.dir = 'auto';
        }
        visit(child);
        return [child];
      });
    };
    visit(node);
  };
}
const markdownComponents: Components = {
  img: ({ alt }) => <>{alt || ''}</>,
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};
const titleComponents: Components = {
  ...markdownComponents,
  p: ({ children }) => <>{children}</>,
  a: ({ children }) => <>{children}</>,
};
export const TaskMarkdown = memo(function TaskMarkdown({
  text,
  title = false,
  pending = false,
}: {
  text: string;
  title?: boolean;
  pending?: boolean;
}) {
  if (title && pending)
    return (
      <>
        <span className="task-title-placeholder" aria-hidden="true" />
        <span className="sr-only">Waiting for a title</span>
      </>
    );
  const source = title ? '\u2060' + text.replace(/\n/g, '\n\u2060') : text;
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, prepareTaskMarkdown]}
      components={title ? titleComponents : markdownComponents}
      skipHtml
    >
      {source}
    </ReactMarkdown>
  );
});

export function CodexLink({
  url,
  notify,
  disabled = false,
  children,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  url?: string | null;
  notify: Notify;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <a
      {...props}
      href={
        !disabled && url
          ? '/open-codex#' + new URLSearchParams({ chat: url }).toString()
          : undefined
      }
      hidden={props.hidden || !url}
      target="_blank"
      rel="noopener noreferrer"
      aria-busy={busy || undefined}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : props.tabIndex}
      onClick={async (event) => {
        props.onClick?.(event);
        if (disabled) {
          event.preventDefault();
          return;
        }
        if (
          !url ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        if (codexPending.has(url)) return;
        codexPending.add(url);
        setBusy(true);
        try {
          await request('/api/open-codex', post({ url }));
        } catch (failure) {
          notify(
            failure instanceof Error
              ? failure.message
              : 'Could not open this chat.',
          );
        } finally {
          codexPending.delete(url);
          if (mounted.current) setBusy(false);
        }
      }}
    >
      {children}
    </a>
  );
}

export function ProjectLinks({
  entries,
  name,
  board,
  notify,
  sidebar = false,
  instance = '',
  disabled = false,
}: {
  entries: TaskEntry[];
  name: string;
  board: BoardSnapshot;
  notify: Notify;
  sidebar?: boolean;
  instance?: string;
  disabled?: boolean;
}) {
  const targets = projectLaunchTargets(entries, instance) as Task[];
  const urls = [
    ...new Set(
      entries
        .map((entry) => entry.task.repositoryUrl)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  return (
    <>
      {!sidebar && <span>{name}</span>}
      {targets.map((task) => {
        const profile = instanceName(board, task);
        const folder = task.mainProjectFolder || task.projectFolder || task.cwd;
        return (
          <CodexLink
            key={task.instanceId}
            className="project-codex-link"
            url={task.projectOpenUrl}
            notify={notify}
            disabled={disabled}
            data-project-open={task.projectOpenUrl}
            title={`New chat in ${name} · ${profile} · ${folder}`}
            aria-label={`Open ${name} in Codex for a new chat · ${profile}`}
          >
            <Icon name="chatgpt" />
            {targets.length > 1 && Array.from(profile)[0]}
          </CodexLink>
        );
      })}
      {urls.map((url) => (
        <a
          key={url}
          className="project-repo-link"
          href={disabled ? undefined : url}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={disabled || undefined}
          tabIndex={disabled ? -1 : undefined}
          title={'Open ' + name + ' on GitHub · ' + url}
          aria-label={'Open ' + name + ' repository on GitHub'}
        >
          <Icon name="github" />
        </a>
      ))}
    </>
  );
}

export function useClock(active: boolean, interval = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [active, interval]);
  return now;
}
// Cards mounted later in a virtualized lane must see the elapsed time since sync.
export const ServerOffsetContext = createContext<number | undefined>(undefined);
export function useServerOffset(serverNow: number) {
  return useMemo(
    () => (Number.isFinite(serverNow) ? serverNow - Date.now() : 0),
    [serverNow],
  );
}
export function useServerNow(
  board: BoardSnapshot,
  active: boolean,
  interval = 1000,
) {
  const offset = useContext(ServerOffsetContext);
  const fallback = useServerOffset(board.serverNow);
  return useClock(active, interval) + (offset ?? fallback);
}
export function StatusView({
  entry,
  board,
  pending,
}: {
  entry: TaskEntry;
  board: BoardSnapshot;
  pending?: PendingTaskAction;
}) {
  const { task, status } = entry;
  const startedAt = runningStartedAt(task) as number | null;
  const changedAt =
    status.kind !== 'progress'
      ? (activityChangedAt(task) as number | null)
      : null;
  const now = useServerNow(board, Boolean(startedAt || changedAt));
  const localNow = useClock(Boolean(pending));
  if (pending) {
    const slow = localNow - pending.startedAt >= 6000;
    const label =
      pending.lane === 'resolved'
        ? (slow ? 'Still resolving' : 'Resolving') + '…'
        : slow
          ? 'Still moving…'
          : 'Moving to ' + laneName(board, pending.lane) + '…';
    return (
      <span className="status task-pending-status">
        <span className="task-pending-spinner" aria-hidden="true" />
        <span className="task-pending-label">{label}</span>
      </span>
    );
  }
  return (
    <span className={'status ' + status.kind} title={status.label}>
      {status.kind === 'progress' ? (
        <span
          className="status-dot"
          key={'pulse-' + (startedAt || 'unknown-start')}
        />
      ) : (
        <Icon name={status.icon} />
      )}
      <span className="status-label">{status.label}</span>
      {startedAt ? (
        <span
          key={'timer-' + startedAt}
          className="running-time"
          data-running-start={startedAt}
          title="Elapsed time since this turn started"
        >
          <span className="time-separator">· </span>
          {formatRunningTime(startedAt, now)}
        </span>
      ) : changedAt ? (
        <span
          className="running-time activity-age"
          data-activity-at={changedAt}
          title={new Date(changedAt).toLocaleString()}
        >
          <span className="time-separator">· </span>
          {formatTimeAgo(changedAt, now)}
        </span>
      ) : null}
    </span>
  );
}
export function TaskRuntime({
  task,
  board,
  mode,
  motion,
}: {
  task: Task;
  board: BoardSnapshot;
  mode: RuntimeIndicatorPreference;
  motion?: RuntimeMotion;
}) {
  const running = runningStartedAt(task) as number | null;
  const startedAt =
    running ?? (motion?.phase === 'exit' ? motion.startedAt : null);
  const now = useServerNow(board, Boolean(running));
  if (!startedAt) return null;
  return (
    <RuntimeIndicator
      key={startedAt}
      mode={mode}
      startedAt={startedAt}
      now={now}
      motion={motion}
    />
  );
}
export function AutoResolvePanel({
  task,
  board,
  actions,
  disabled = false,
}: {
  task: Task;
  board: BoardSnapshot;
  actions: TaskActions;
  disabled?: boolean;
}) {
  const auto = task.autoResolve;
  const active = !isDone(task) && !task.later && auto?.state === 'pending';
  const now = useServerNow(board, active, 100);
  if (!active || !auto || auto.deadline === undefined) return null;
  const delayMs = auto.delayMs || 30000;
  const remaining = Math.max(0, Math.min(delayMs, auto.deadline - now));
  const busy = actions.cancelPending.has(task.id);
  return (
    <div
      className="auto-resolve-panel"
      data-auto-deadline={auto.deadline}
      data-auto-delay={delayMs}
    >
      <div className="auto-resolve-row">
        <strong data-auto-label>
          {remaining
            ? 'Resolving in ' + Math.ceil(remaining / 1000) + 's'
            : 'Resolving…'}
        </strong>
        <button
          className="auto-resolve-cancel"
          data-cancel-auto={task.id}
          aria-label={'Cancel auto-resolve: ' + task.title}
          aria-busy={busy}
          disabled={disabled || busy}
          onClick={() => {
            void actions.cancelAutoResolve(task);
          }}
        >
          {busy ? 'Cancelling…' : 'Cancel'}
        </button>
      </div>
      <div
        className="auto-resolve-track"
        role="progressbar"
        aria-label={'Automatic resolution countdown: ' + task.title}
        aria-valuemin={0}
        aria-valuemax={delayMs / 1000}
        aria-valuenow={Number(((delayMs - remaining) / 1000).toFixed(1))}
      >
        <div
          className="auto-resolve-fill"
          style={{ width: (1 - remaining / delayMs) * 100 + '%' }}
        />
      </div>
      {!task.codexGenerated && (
        <p>
          {auto.reason === 'merge'
            ? 'PR merged'
            : auto.reason === 'close'
              ? 'PR closed'
              : 'Quick answer'}{' '}
          · moves to Resolved when the bar fills
        </p>
      )}
    </div>
  );
}
export function AutoResolveControl({
  task,
  board,
  actions,
  location = 'card',
  disabled = false,
  reset = true,
}: {
  task: Task;
  board: BoardSnapshot;
  actions: TaskActions;
  location?: string;
  disabled?: boolean;
  reset?: boolean;
}) {
  if (!isCodex(task)) return null;
  if (task.columnId) {
    const paused = 'Auto-resolve is paused in custom columns';
    return (
      <span className="task-auto-control" title={paused}>
        <button
          type="button"
          className="task-auto-icon"
          disabled
          aria-label={paused}
        >
          <Icon name="clock-check" />
        </button>
        {location === 'detail' && (
          <span className="task-auto-caption">{paused}</span>
        )}
      </span>
    );
  }
  const enabled = taskAutoResolveEnabled(task, board.autoResolve);
  const inherited = typeof task.autoResolveOverride !== 'boolean';
  const busy = actions.autoPending.has(task.id);
  return (
    <span className="task-auto-control">
      <button
        type="button"
        className={'task-auto-icon' + (enabled ? ' is-active' : '')}
        data-auto-task={task.id}
        data-auto-location={location}
        disabled={disabled || busy}
        aria-pressed={enabled}
        aria-busy={busy}
        aria-label={
          'Auto-resolve ' + (enabled ? 'on' : 'off') + ': ' + task.title
        }
        aria-describedby="task-auto-help"
        title={
          'Auto-resolve ' +
          (enabled ? 'on' : 'off') +
          ' · ' +
          (!inherited
            ? 'Task override'
            : task.codexGenerated
              ? 'From Settings · Codex-generated chats'
              : 'From Settings') +
          '. Click to turn ' +
          (enabled ? 'off' : 'on') +
          '.'
        }
        onClick={() => {
          void actions.setAutoResolve(task, !enabled, location);
        }}
      >
        <Icon name="clock-check" />
      </button>
      {location === 'detail' && (
        <span className="task-auto-caption">Auto resolve</span>
      )}
      {!inherited && reset && location !== 'card' && (
        <button
          type="button"
          className="task-auto-reset"
          data-auto-reset={task.id}
          disabled={disabled || busy}
          title={
            'Use Settings (default: ' +
            (taskAutoResolveDefault(task, board.autoResolve) ? 'on' : 'off') +
            ')'
          }
          aria-label={'Use Settings: ' + task.title}
          onClick={() => {
            void actions.setAutoResolve(task, null, location);
          }}
        >
          <Icon name="undo" />
          {location === 'detail' && 'Use Settings'}
        </button>
      )}
    </span>
  );
}
export function TerminalButton({
  entry,
  actions,
  detail = false,
  disabled = false,
}: {
  entry: TaskEntry;
  actions: TaskActions;
  detail?: boolean;
  disabled?: boolean;
}) {
  const { task } = entry;
  if (!isCodex(task)) return null;
  const busy = actions.terminalPending.has(task.id);
  return (
    <button
      type="button"
      id={detail ? 'detail-open-terminal' : undefined}
      className={detail ? 'btn quiet' : 'icon-btn'}
      data-task-focus-key={entryKey(entry)}
      data-task-focus-role="terminal"
      title={
        task.cwd || task.projectFolder
          ? 'Open Terminal in ' + (task.cwd || task.projectFolder)
          : 'Working directory unavailable'
      }
      aria-label={'Open Terminal: ' + task.title}
      disabled={disabled || !(task.cwd || task.projectFolder) || busy}
      aria-busy={busy}
      onClick={() => {
        void actions.openTerminal(task);
      }}
    >
      <Icon name="terminal" />
      {detail && <span>Open Terminal</span>}
    </button>
  );
}
export function TaskMoveError({
  task,
  actions,
}: {
  task: Task;
  actions: TaskActions;
}) {
  const failure = actions.moveErrors.get(task.id);
  if (!failure) return null;
  return (
    <div className="task-move-error" role="alert">
      <span>
        {failure.lane === 'resolved'
          ? 'Couldn’t resolve this task.'
          : 'Couldn’t move this task.'}
      </span>
      <button
        className="task-move-retry"
        onClick={() => {
          void actions.moveTask(task, failure.lane);
        }}
      >
        Try again
      </button>
    </div>
  );
}
export function PendingFeedback({
  pending,
  rail = false,
}: {
  pending?: PendingTaskAction;
  rail?: boolean;
}) {
  const now = useClock(Boolean(pending));
  return (
    <>
      {pending && rail && (
        <div className="task-pending-rail" aria-hidden="true" />
      )}
      {pending && now - pending.startedAt >= 6000 && (
        <div className="task-pending-message">
          Taking longer than usual. Your task is still here.
        </div>
      )}
    </>
  );
}
export function capturePending(
  pending: PendingTaskAction | undefined,
  event: SyntheticEvent,
) {
  if (!pending) return;
  if ('key' in event && !['Enter', ' '].includes(String(event.key))) return;
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopImmediatePropagation();
}
export function usePendingFocus(
  ref: RefObject<HTMLElement | null>,
  pending?: PendingTaskAction,
) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (pending && root?.contains(document.activeElement))
      root.focus({ preventScroll: true });
  }, [pending, ref]);
}
export function InlineEditor({
  task,
  field,
  actions,
  onFinish,
  onPendingChange,
  detail = false,
}: {
  task: Task;
  field: EditField;
  actions: TaskActions;
  onFinish: () => void;
  onPendingChange?: (pending: boolean) => void;
  detail?: boolean;
}) {
  const [value, setValue] = useState(task[field] || '');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const grow = () => {
    if (field !== 'title' || !input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = input.current.scrollHeight + 2 + 'px';
  };
  useLayoutEffect(() => {
    input.current?.focus();
    if (field === 'title') input.current?.select();
    grow();
  }, []);
  return (
    <form
      className={
        'task-inline-editor' + (field === 'title' ? ' task-title-editor' : '')
      }
      aria-busy={pending || undefined}
      onSubmit={async (event) => {
        event.preventDefault();
        if (pendingRef.current) return;
        const text = value.trim();
        if (field === 'title' && !text) {
          setError('Enter a task title.');
          input.current?.focus();
          return;
        }
        pendingRef.current = true;
        setPending(true);
        onPendingChange?.(true);
        setError('');
        try {
          await actions.editTask(task, field, text);
          onFinish();
        } catch (failure) {
          setError(
            failure instanceof Error
              ? failure.message
              : 'The request could not be completed.',
          );
        } finally {
          pendingRef.current = false;
          setPending(false);
          onPendingChange?.(false);
          input.current?.focus();
        }
      }}
    >
      <textarea
        dir="auto"
        ref={input}
        value={value}
        maxLength={field === 'title' ? 240 : 4000}
        rows={field === 'title' ? 1 : 3}
        aria-label={field === 'title' ? 'Task title' : 'Task note'}
        disabled={pending}
        style={
          field === 'title'
            ? {
                fontSize: detail ? '25px' : '15px',
                fontWeight: 600,
                lineHeight: detail ? 1.4 : 1.48,
                letterSpacing: detail ? '-.7px' : '-.2px',
              }
            : { fontSize: detail ? '14px' : undefined, lineHeight: 1.65 }
        }
        onChange={(event) => {
          setValue(event.target.value);
          grow();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!pendingRef.current) onFinish();
          }
          if (
            event.key === 'Enter' &&
            (field === 'title' || event.ctrlKey || event.metaKey)
          ) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <div className="task-editor-actions">
        {field === 'note' && (
          <Button
            type="button"
            variant="icon"
            className="clear-note"
            title="Clear note"
            aria-label="Clear note"
            disabled={pending || !value}
            onClick={() => {
              const textarea = input.current;
              if (!textarea || pendingRef.current) return;
              textarea.focus({ preventScroll: true });
              textarea.select();
              // Native deletion keeps the draft in the textarea’s undo history.
              if (document.activeElement === textarea)
                document.execCommand?.('delete');
              setValue('');
              setError('');
            }}
          >
            <Icon name="eraser" />
          </Button>
        )}
        <Button
          type="submit"
          variant="icon"
          title={field === 'title' ? 'Save title' : 'Save note'}
          aria-label={field === 'title' ? 'Save title' : 'Save note'}
          disabled={pending}
        >
          <Icon name="check" />
        </Button>
        <Button
          type="button"
          variant="icon"
          title="Cancel editing"
          aria-label="Cancel editing"
          disabled={pending}
          onClick={onFinish}
        >
          <Icon name="close" />
        </Button>
      </div>
      <p className="task-editor-error" role="alert" hidden={!error}>
        {error}
      </p>
    </form>
  );
}
export function TaskNote({
  entry,
  actions,
  editing = false,
  onEdit,
  onFinish,
  onPendingChange,
  hidden = false,
  disabled = false,
  detail = false,
}: {
  entry: TaskEntry;
  actions: TaskActions;
  editing?: boolean;
  onEdit: () => void;
  onFinish: () => void;
  onPendingChange?: (pending: boolean) => void;
  hidden?: boolean;
  disabled?: boolean;
  detail?: boolean;
}) {
  const { task } = entry;
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const note = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = note.current;
    if (!node) return;
    const measure = () =>
      setOverflow(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [task.note, editing]);
  return (
    <div
      className={'task-note-area' + (expanded ? ' expanded' : '')}
      hidden={hidden && !editing}
    >
      {editing ? (
        <InlineEditor
          task={task}
          field="note"
          actions={actions}
          onFinish={onFinish}
          onPendingChange={onPendingChange}
          detail={detail}
        />
      ) : (
        <div
          ref={note}
          className={
            task.note ? 'task-note task-markdown' : 'task-note task-note-empty'
          }
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled || undefined}
          aria-label={(task.note ? 'Edit' : 'Add') + ' note: ' + task.title}
          onClick={(event) => {
            if (!disabled && !(event.target as Element).closest('a')) onEdit();
          }}
          onKeyDown={(event) => {
            if (
              !disabled &&
              event.target === event.currentTarget &&
              ['Enter', ' '].includes(event.key)
            ) {
              event.preventDefault();
              onEdit();
            }
          }}
        >
          {task.note ? (
            <TaskMarkdown text={task.note} />
          ) : (
            <>
              <Icon name="plus" />
              <span>Add note</span>
            </>
          )}
        </div>
      )}
      {task.note && (
        <button
          className="task-note-more"
          hidden={!overflow && !expanded}
          aria-expanded={expanded}
          disabled={disabled}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
export function useNativeDialog(
  ref: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
  canClose: () => boolean = () => true,
) {
  const callbacks = useRef({ onClose, canClose });
  callbacks.current = { onClose, canClose };
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const active =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      returnFocus.current = active;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      requestAnimationFrame(() => {
        if (
          returnFocus.current?.isConnected &&
          returnFocus.current.getClientRects().length
        )
          returnFocus.current.focus({ preventScroll: true });
      });
    }
  }, [open, ref]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    let outside = false;
    const isOutside = (event: MouseEvent | PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.target === dialog &&
        (event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom)
      );
    };
    const cancel = (event: Event) => {
      event.preventDefault();
      if (callbacks.current.canClose()) callbacks.current.onClose();
    };
    const down = (event: PointerEvent) => {
      outside = event.button === 0 && isOutside(event);
    };
    const click = (event: MouseEvent) => {
      const dismiss = outside && isOutside(event);
      outside = false;
      if (dismiss && callbacks.current.canClose()) callbacks.current.onClose();
    };
    const reset = () => {
      outside = false;
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('pointerdown', down);
    dialog.addEventListener('click', click);
    dialog.addEventListener('pointercancel', reset);
    dialog.addEventListener('close', reset);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('pointerdown', down);
      dialog.removeEventListener('click', click);
      dialog.removeEventListener('pointercancel', reset);
      dialog.removeEventListener('close', reset);
    };
  }, [ref]);
}
export { Fragment };
