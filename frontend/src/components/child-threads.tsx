import { isCodex } from '../lib/agents.ts';
import { ChevronDown, GitFork } from 'lucide-react';
import type { TaskSurfaceProps } from './task-card.tsx';
import { CodexLink, StatusView } from './task-shared.tsx';
import { Icon } from './icon.tsx';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from './ui/popover.tsx';

export function ChildThreads({
  entry,
  board,
  actions,
}: Pick<TaskSurfaceProps, 'entry' | 'board' | 'actions'>) {
  const children = entry.children;
  if (!children?.length) return null;
  const attention = children.some((child) => child.status.attention);
  const running = children.some((child) => child.status.kind === 'progress');
  const label =
    children.length +
    (children.length === 1 ? ' child thread' : ' child threads') +
    (attention ? ' · Needs attention' : running ? ' · Running' : '');
  return (
    <Popover>
      <PopoverTrigger
        className="thread-badge"
        title={label}
        aria-label={label}
        disabled={actions.pending.has(entry.task.id)}
      >
        <GitFork size={14} aria-hidden="true" />
        {children.length}
        {(attention || running) && (
          <span
            className={'status-dot ' + (attention ? 'warning' : 'progress')}
          />
        )}
        <ChevronDown size={14} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="thread-menu"
        aria-label="Child threads"
      >
        <div className="thread-heading">
          Child threads <span>{children.length}</span>
          <PopoverClose className="icon-btn" aria-label="Close child threads">
            <Icon name="close" />
          </PopoverClose>
        </div>
        <div className="thread-list">
          {children.map((child) => {
            const { task, status } = child;
            const empty =
              task.userMessageCount === 0 &&
              task.codexStatus === 'Activity unavailable';
            const content = (
              <>
                <span>
                  <strong dir="auto">{task.title}</strong>
                  <StatusView
                    board={board}
                    entry={
                      empty
                        ? {
                            ...child,
                            status: { ...status, label: 'No messages' },
                          }
                        : child
                    }
                  />
                </span>
                {isCodex(task) && task.openUrl && <Icon name="open" />}
              </>
            );
            return isCodex(task) && task.openUrl ? (
              <CodexLink
                key={task.id}
                className="thread-row"
                url={task.openUrl}
                notify={actions.notify}
                title="Open in Codex"
              >
                {content}
              </CodexLink>
            ) : (
              <div key={task.id} className="thread-row">
                {content}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
