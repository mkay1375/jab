import { useState } from 'react';
import {
  Copy,
  BriefcaseBusiness,
  UserRound,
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
  instanceIds: [],
  projects: [],
  notes: false,
  excerpts: false,
  chats: false,
  briefings: false,
};

export function mcpDraft(board?: BoardSnapshot): McpSettings {
  if (!board?.mcp) return off;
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
  const [expanded, setExpanded] = useState(false);
  const missing = value.enabled && !value.instanceIds.length;
  const owners = new Map<string, Set<string>>();
  // Match the exact task key used for authorization, without inferring
  // a repository from a different task in the same folder.
  const projects = new Map(value.projects.map((key) => [key, key]));
  for (const task of board.tasks) {
    if (!value.instanceIds.includes(task.instanceId)) continue;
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
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key)!.add(task.instanceId);
  }
  const config =
    '[mcp_servers.jab]\ncommand = ' +
    JSON.stringify(board.mcp?.command) +
    '\nargs = ["mcp"]';
  return (
    <>
      <label className="row mcp-access">
        <span className="copy">
          <strong id="mcp-title">Read-only MCP access</strong>
          <span className="help" id="mcp-help">
            {value.enabled
              ? 'Local MCP clients can read shared tasks. Task titles may include prompts.'
              : 'MCP clients can’t read any tasks. Your selections are kept for next time.'}
          </span>
        </span>
        <span aria-hidden="true">{value.enabled ? 'On' : 'Off'}</span>
        <input
          id="mcp-enabled"
          type="checkbox"
          className="switch"
          role="switch"
          aria-labelledby="mcp-title"
          aria-describedby="mcp-help"
          checked={value.enabled}
          disabled={saving || (!sources.length && !value.enabled)}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
        />
      </label>
      <fieldset
        disabled={!value.enabled || saving}
        aria-labelledby="mcp-source"
      >
        <div className="mcp-sources">
          <strong id="mcp-source">
            Share tasks from these Codex instances
          </strong>
          <div className="mcp-choices">
            {sources.map(({ id, name, custom }) => (
              <label key={id}>
                {custom ? (
                  <Icon name="terminal" />
                ) : id === 'business' ? (
                  <BriefcaseBusiness className="icon" />
                ) : (
                  <UserRound className="icon" />
                )}
                {name}
                <input
                  type="checkbox"
                  name="mcpInstance"
                  value={id}
                  checked={value.instanceIds.includes(id)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      instanceIds: sources
                        .map((source) => source.id)
                        .filter((key) =>
                          key === id
                            ? e.target.checked
                            : value.instanceIds.includes(key),
                        ),
                    })
                  }
                />
              </label>
            ))}
          </div>
          <p className="help" role="status" data-error={missing}>
            {!sources.length
              ? 'Enable sync in Codex instances and save before sharing tasks.'
              : missing
                ? 'Choose at least one instance or turn off MCP access.'
                : 'The settings below apply to all selected instances.'}
          </p>
          {!!sources.length && !sameSources && (
            <p className="help">
              Save instance changes before granting access to new or changed
              sources.
            </p>
          )}
        </div>
        <details className="mcp-projects" inert={!value.enabled || missing}>
          <summary className="row">
            <Icon name="folder" />
            <strong>Projects</strong>
            <span className="muted">
              {!value.instanceIds.length
                ? 'No instances selected'
                : value.projects.length
                  ? value.projects.length + ' selected'
                  : 'All projects'}
            </span>
            <span className="arrow">
              <Icon name="chevron" />
            </span>
          </summary>
          <p className="help">
            Select projects to limit access. To see older projects, choose “Load
            previous 7 days” on the board.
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
              <span aria-hidden="true" className="muted">
                {sources
                  .filter((source) => owners.get(key)?.has(source.id))
                  .map((source) => source.name)
                  .join(', ')}
              </span>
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
          help={
            value.chats
              ? 'Included with full conversations.'
              : 'Read short excerpts from individual tasks.'
          }
          checked={value.excerpts || value.chats}
          disabled={saving || value.chats}
          onChange={(excerpts) => onChange({ ...value, excerpts })}
        />
        <SettingSwitch
          id="mcp-chats"
          icon={<MessagesSquare className="icon" />}
          title="Full conversations"
          help="Read and search entire chats. Includes excerpts."
          checked={value.chats}
          disabled={saving}
          onChange={(chats) => onChange({ ...value, chats })}
        />
        <SettingSwitch
          id="mcp-briefings"
          icon={<Sunrise className="icon" />}
          title="Saved briefings"
          help={
            value.projects.length
              ? 'Select All projects to share saved briefings.'
              : 'Read saved reports only when all their sources are shared.'
          }
          checked={value.briefings}
          disabled={saving || !!value.projects.length}
          onChange={(briefings) => onChange({ ...value, briefings })}
        />
      </fieldset>
      {board.mcp?.command && (
        <div className="mcp-config">
          <div className="instance-head">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls="mcp-config"
              onClick={() => setExpanded(!expanded)}
            >
              <Icon name="chevron" />
              <strong>Connect Codex</strong>
            </button>
            <Button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(config);
                  setCopyStatus('Configuration copied.');
                } catch {
                  setExpanded(true);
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
          <pre id="mcp-config" hidden={!expanded}>
            {config}
          </pre>
          <span role="status">{copyStatus}</span>
        </div>
      )}
    </>
  );
}
