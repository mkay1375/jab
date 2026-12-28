import { CircleHelp, Monitor, Moon, Network, Sun, X } from 'lucide-react';
import { useState } from 'react';
import { projectKey } from '../../../public/board-model.js';
import { preferenceStorage } from '../../../public/preferences.js';
import { useNativeDialog } from '../lib/native-dialog.ts';
import type { usePreferences } from '../lib/preferences.ts';
import type { graphRelations } from '../lib/task-graph.ts';
import type { TaskEntry } from '../lib/types.ts';
import './graph-navigation.css';

export function ShowInGraph({
  entry,
  onShowGraph,
  disabled,
}: {
  entry: TaskEntry;
  onShowGraph?: (entry: TaskEntry) => void;
  disabled: boolean;
}) {
  if (!onShowGraph) return null;
  return (
    <button
      type="button"
      className="icon-btn show-in-graph"
      aria-label={'Show in graph: ' + entry.task.title}
      title="Show in graph"
      disabled={disabled}
      onClick={() => onShowGraph(entry)}
    >
      <Network size={15} className="graph-icon" aria-hidden="true" />
    </button>
  );
}

export function GraphDisplay({
  time,
  setTime,
  preferences,
  notify,
}: {
  time: boolean;
  setTime: (value: boolean) => void;
  preferences: ReturnType<typeof usePreferences>;
  notify: (message: string) => void;
}) {
  const { onSaved, ...current } = preferences;
  return (
    <>
      <label className="today graph-time">
        Show activity times
        <input
          type="checkbox"
          checked={time}
          onChange={(event) => setTime(event.target.checked)}
        />
      </label>
      <p>Theme</p>
      <div className="graph-theme" role="group" aria-label="Theme">
        {(
          [
            ['system', Monitor],
            ['light', Sun],
            ['dark', Moon],
          ] as const
        ).map(([theme, Icon]) => (
          <button
            key={theme}
            aria-pressed={theme === current.theme}
            onClick={async () => {
              onSaved({ ...current, theme });
              try {
                preferenceStorage.setItem('jab-theme', theme);
                await preferenceStorage.whenSaved();
              } catch {
                notify('Could not save your theme preference.');
              }
            }}
          >
            <Icon size={14} aria-hidden="true" />
            {theme}
          </button>
        ))}
      </div>
    </>
  );
}

export function GraphInfo({
  entries,
  relations,
}: {
  entries: TaskEntry[];
  relations: ReturnType<typeof graphRelations>;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const dialog = useNativeDialog(open, close);
  return (
    <>
      <button
        className="graph-help"
        onClick={() => setOpen(true)}
        aria-label="How to read the graph"
      >
        <CircleHelp size={15} aria-hidden="true" />
        <span>How to read the graph</span>
      </button>
      <dialog
        className="graph-info"
        {...dialog}
        aria-labelledby="graph-info-title"
      >
        <header className="dialog-head">
          <h2 id="graph-info-title">How to read the graph</h2>
          <button
            className="icon-btn"
            aria-label="Close graph information"
            onClick={close}
          >
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <p>
            All projects previews a branch from each matching project. Select a
            project to browse its tasks or a branch count to see all the tasks
            it created, including work in other projects. Use the panel icon to
            open task details.
          </p>
          <dl>
            <dt>Projects</dt>
            <dd>{new Set(entries.map(({ task }) => projectKey(task))).size}</dd>
            <dt>Loaded tasks</dt>
            <dd>{entries.length}</dd>
            <dt>Tasks that created others</dt>
            <dd>{relations.children.size}</dd>
            <dt>Creation links</dt>
            <dd>{relations.parent.size}</dd>
          </dl>
          <p>
            Links require a successful Codex create_thread call and both tasks
            in the loaded history. Attached chats, forks and subagents alone
            don’t establish a link.
          </p>
          <p>
            To see more links, load older tasks or turn on “Show Codex-generated
            chats” in Board settings. Search results include their ancestors for
            context.
          </p>
        </div>
      </dialog>
    </>
  );
}
