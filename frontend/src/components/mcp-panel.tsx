import { useState } from 'react';
import {
  Copy,
  Layers,
  MessageSquare,
  MessagesSquare,
  StickyNote,
  Sunrise,
} from 'lucide-react';
import { projectKey } from '../../../public/board-model.js';
import type { BoardSnapshot, McpSettings } from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { SettingSwitch } from './settings-panels.tsx';

const off: McpSettings = {
  enabled: false,
  instanceId: '',
  other: false,
  projects: [],
  notes: false,
  excerpts: false,
  chats: false,
  briefings: false,
};

export function mcpDraft(board?: BoardSnapshot): McpSettings {
  if (!board?.mcp?.enabled) return off;
  const { command: _, ...settings } = board.mcp;
  return settings;
}

export function McpPanel({
  board,
  sources,
  sameSources,
  value,
  onChange,
  saving,
}: {
  board: BoardSnapshot;
  sources: BoardSnapshot['instances'];
  sameSources: boolean;
  value: McpSettings;
  onChange: (value: McpSettings) => void;
  saving: boolean;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  // Match the exact task key used for authorization, without inferring
  // a repository from a different task in the same folder.
  const projects = new Map(value.projects.map((key) => [key, key]));
  for (const task of board.tasks) {
    if (!value.other && task.instanceId !== value.instanceId) continue;
    // Include the Git host in the grant, even when two repositories
    // have the same owner and name.
    const source = task.repositoryUrl
      ? { ...task, repository: task.repositoryUrl }
      : task;
    const key = projectKey(source);
    const label =
      task.environmentId && task.environmentId !== 'local'
        ? task.environmentId +
          ' · ' +
          projectKey({ ...source, environmentId: 'local' })
        : key;
    projects.set(key, label);
  }
  const config =
    '[mcp_servers.jab]\ncommand = ' +
    JSON.stringify(board.mcp?.command) +
    '\nargs = ["mcp"]';
  return (
    <>
      <h3 id="mcp-source">Read-only MCP access</h3>
      <p className="help">
        Choose a source for local MCP clients. Task titles can include prompts.
      </p>
      <div className="segments" role="radiogroup" aria-labelledby="mcp-source">
        {[{ id: '', name: 'Off' }, ...sources].map(({ id, name }) => (
          <label key={id}>
            <input
              type="radio"
              className="hidden-radio"
              name="mcpInstance"
              value={id}
              checked={value.instanceId === id}
              disabled={saving}
              onChange={() =>
                onChange({ ...off, enabled: !!id, instanceId: id })
              }
            />
            <span>{name}</span>
          </label>
        ))}
      </div>
      {(!sources.length || !sameSources) && (
        <p className="help">
          Save instance changes before granting access to new or changed
          sources.
        </p>
      )}
      {value.enabled && (
        <>
          {sameSources && sources.length > 1 && (
            <SettingSwitch
              id="mcp-other"
              icon={<Layers className="icon" />}
              title="Include other instances"
              help="Share data from all currently syncing instances."
              checked={value.other}
              disabled={saving}
              onChange={(other) => onChange({ ...value, other })}
            />
          )}
          <details className="mcp-projects">
            <summary>
              <span className="arrow">
                <Icon name="chevron" />
              </span>
              Projects ·{' '}
              {value.projects.length
                ? value.projects.length + ' selected'
                : 'All projects'}
            </summary>
            <p className="help">
              Select projects to limit access. Load more history to see older
              projects.
            </p>
            <label>
              <input
                type="checkbox"
                checked={!value.projects.length}
                disabled={saving || !value.projects.length}
                onChange={() => onChange({ ...value, projects: [] })}
              />
              All projects, including future projects
            </label>
            {[...projects.keys()].sort().map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={value.projects.includes(key)}
                  disabled={
                    saving ||
                    (value.projects.length === 1 && value.projects[0] === key)
                  }
                  onChange={(e) =>
                    onChange({
                      ...value,
                      briefings: false,
                      projects: e.target.checked
                        ? [...value.projects, key]
                        : value.projects.filter((p) => p !== key),
                    })
                  }
                />
                {projects.get(key)}
              </label>
            ))}
          </details>
          <SettingSwitch
            id="mcp-notes"
            icon={<StickyNote className="icon" />}
            title="Task notes"
            help="Read and search notes saved in JAB."
            checked={value.notes}
            disabled={saving}
            onChange={(notes) => onChange({ ...value, notes })}
          />
          <SettingSwitch
            id="mcp-excerpts"
            icon={<MessageSquare className="icon" />}
            title="Chat excerpts"
            help="Read short excerpts for an individual task."
            checked={value.excerpts || value.chats}
            disabled={saving || value.chats}
            onChange={(excerpts) => onChange({ ...value, excerpts })}
          />
          <SettingSwitch
            id="mcp-chats"
            icon={<MessagesSquare className="icon" />}
            title="Full conversations"
            help="Read messages and search across chats. Includes excerpts."
            checked={value.chats}
            disabled={saving}
            onChange={(chats) => onChange({ ...value, chats })}
          />
          <SettingSwitch
            id="mcp-briefings"
            icon={<Sunrise className="icon" />}
            title="Saved briefings"
            help="Requires all projects and access to the sources used in the report."
            checked={value.briefings}
            disabled={saving || !!value.projects.length}
            onChange={(briefings) => onChange({ ...value, briefings })}
          />
        </>
      )}
      {board.mcp?.command && (
        <div className="mcp-config">
          <div className="instance-head">
            <strong>Connect Codex</strong>
            <Button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(config);
                  setCopyStatus('Configuration copied.');
                } catch {
                  setCopyStatus('Select and copy the configuration below.');
                }
              }}
            >
              <Copy className="icon" />
              Copy configuration
            </Button>
          </div>
          <p className="help">
            Add this to your Codex config.toml and restart Codex. Keep JAB
            running.
          </p>
          <pre>{config}</pre>
          <span role="status">{copyStatus}</span>
        </div>
      )}
    </>
  );
}
