import { ChevronRight, CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { exampleMapping, type CommandConfig } from '../lib/agents.ts';

type Mapping = typeof exampleMapping;
const fields = {
  id: 'Session ID',
  time: 'Timestamp',
  project: 'Project',
  title: 'Title (optional)',
  role: 'Role',
  message: 'Message',
  status: 'Status',
  running: 'Running value',
} as const;
const record = {
  session: 's1',
  at: '2026-01-02T03:04:05Z',
  cwd: '/workspace/demo-project',
  role: 'assistant',
  text: 'Checking tests',
  state: 'busy',
};

export function MappingFields({
  name,
  folder,
  value,
  onChange,
}: {
  name: ReactNode;
  folder: ReactNode;
  value: Mapping;
  onChange: (mapping: Mapping) => void;
}) {
  function field(key: Exclude<keyof Mapping, 'version'>, label: string) {
    return (
      <label key={key}>
        {label}
        <input
          required={key !== 'title'}
          value={value[key]}
          placeholder={key === 'title' ? 'Use first message' : undefined}
          maxLength={256}
          spellCheck={false}
          onChange={(event) =>
            onChange({ ...value, [key]: event.target.value })
          }
        />
      </label>
    );
  }
  return (
    <>
      <p className="subtitle">
        Choose a folder and match your log fields to JAB’s conversation fields.
      </p>
      <div className="grid-two">
        {name}
        {field('pattern', 'File pattern')}
      </div>
      {folder}
      <div className="split map-head">
        <h3>Field mapping</h3>
        <button
          type="button"
          className="text-btn"
          onClick={() => onChange(exampleMapping)}
        >
          Use example
        </button>
      </div>
      <div className="mapping">
        {Object.entries(fields).map(([key, label]) =>
          field(key as keyof typeof fields, label),
        )}
      </div>
      <details className="caps">
        <summary>
          <ChevronRight className="icon" />
          Sample record and schema
        </summary>
        Example record<pre className="record">{JSON.stringify(record)}</pre>
        Current mapping · Schema v1
        <pre className="record">{JSON.stringify(value, null, 2)}</pre>
      </details>
    </>
  );
}

export function CommandFields({
  name,
  command,
  change,
  trusted,
  setTrusted,
}: {
  name: ReactNode;
  command: CommandConfig;
  change: (config: CommandConfig) => void;
  trusted: boolean;
  setTrusted: (trusted: boolean) => void;
}) {
  function edit(patch: Partial<CommandConfig>) {
    change({ ...command, ...patch });
    setTrusted(false);
  }
  return (
    <>
      <p className="subtitle">
        Review the local command before checking what the agent can share.
      </p>
      <div className="acp-fields">
        {name}
        <label>
          Executable
          <input
            required
            spellCheck={false}
            placeholder="Absolute executable path"
            value={command.executable}
            onChange={(e) => edit({ executable: e.target.value })}
          />
        </label>
        <label>
          Arguments
          <textarea
            rows={2}
            placeholder="One literal argument per line"
            spellCheck={false}
            value={command.args.join('\n')}
            onChange={(e) =>
              edit({ args: e.target.value ? e.target.value.split('\n') : [] })
            }
          />
        </label>
        <span className="help">
          JAB saves this command. Leave out passwords, tokens and other secrets.
        </span>
      </div>
      <p className="notice warning">
        <CircleAlert className="icon" />
        After native confirmation, checking access starts a local program with
        your user permissions. Only run commands you trust.
      </p>
      <label className="trust">
        <input
          type="checkbox"
          checked={command.readOnlyLoad}
          onChange={(e) => edit({ readOnlyLoad: e.target.checked })}
        />
        Allow session/load. I verified that this agent loads history without
        starting work or changing sessions.
      </label>
      <label className="trust">
        <input
          type="checkbox"
          checked={trusted}
          onChange={(e) => setTrusted(e.target.checked)}
        />
        I trust this executable and its arguments.
      </label>
    </>
  );
}
