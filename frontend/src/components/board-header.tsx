import { Menu } from '@base-ui/react/menu';
import { Check, ChevronDown, Folder, LayoutGrid } from 'lucide-react';
import type { SyncStatus } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import './board-header.css';

interface Project {
  key: string;
  name: string;
}

export function ProjectChooser({
  groups,
  current,
  pick,
}: {
  groups: Project[];
  current?: Project;
  pick: (key: string) => void;
}) {
  const title = current?.name || 'All projects';
  return (
    <div className="project-scope">
      <Menu.Root modal={false}>
        <h1 id="page-title">
          <Menu.Trigger id="project-trigger" title={title}>
            <span>{title}</span>
            <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" />
          </Menu.Trigger>
        </h1>
        <Menu.Portal>
          <Menu.Positioner
            align="start"
            sideOffset={9}
            className="project-positioner"
          >
            <Menu.Popup
              className="project-choices"
              aria-label="Select project"
              data-slot="popover-content"
            >
              {[{ name: 'All projects', key: '' }, ...groups].map(
                ({ key, name }) => {
                  const selected = (current?.key ?? '') === key;
                  const ProjectIcon = key ? Folder : LayoutGrid;
                  return (
                    <Menu.Item
                      key={key}
                      className="project-choice"
                      aria-current={selected ? 'page' : undefined}
                      onClick={() => pick(key)}
                    >
                      <ProjectIcon
                        size={15}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>{name}</span>
                      {selected && (
                        <Check size={15} strokeWidth={2} aria-hidden="true" />
                      )}
                    </Menu.Item>
                  );
                },
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}

export function SyncRow({
  sync,
  refresh,
  failed,
}: {
  sync: SyncStatus;
  refresh: () => Promise<void>;
  failed: boolean;
}) {
  return (
    <div className="sync-row">
      <span id="sync-status" role="status">
        <i
          className={failed ? 'online sync-error' : 'online'}
          aria-hidden="true"
        />
        {sync.text}
      </span>
      <button
        id="refresh"
        type="button"
        className="btn"
        disabled={sync.busy}
        aria-busy={sync.busy}
        onClick={() => void refresh()}
      >
        <Icon name="refresh" className={sync.busy ? 'spin' : undefined} />
        Sync now
      </button>
    </div>
  );
}
