import { Check, ChevronRight, Monitor, RefreshCw } from 'lucide-react';
import { environmentId, harnessNames, type Harness } from '../lib/agents.ts';
import type { Instance } from '../lib/types.ts';
import { AgentMark, AgentLabel } from './agent-mark.tsx';

export function AgentChooser({
  distro,
  distros,
  scan,
  active,
  candidates,
  busy,
  choose,
}: {
  distro?: string;
  distros: string[];
  scan: (distro?: string) => void;
  active: Instance[];
  candidates: Instance[];
  busy: boolean;
  choose: (harness: Harness) => void;
}) {
  function option(harness: Harness, description?: string) {
    const added = active.filter(
      (i) =>
        (i.harness ?? 'codex') === harness &&
        environmentId(i) === (distro ? 'wsl:' + distro : 'local'),
    ).length;
    const count = candidates.filter(
      (i) => (i.harness ?? 'codex') === harness,
    ).length;
    return (
      <button
        className="agent-choice"
        type="button"
        key={harness}
        onClick={() => choose(harness)}
      >
        <AgentMark harness={harness} />
        <span className="copy">
          <AgentLabel harness={harness}>
            <strong>{harnessNames[harness]}</strong>
          </AgentLabel>
          <span className="help">
            {description ||
              (busy
                ? 'Scanning…'
                : added
                  ? added + ' added · ' + count + ' available'
                  : count
                    ? count + ' profile' + (count === 1 ? '' : 's') + ' found'
                    : 'Choose a folder')}
          </span>
        </span>
        {!!added && (
          <span className="mini-check">
            <Check />
          </span>
        )}
        <ChevronRight className="icon" />
      </button>
    );
  }
  return (
    <>
      <p className="subtitle">
        Choose an agent to see its conversations on your board.
      </p>
      <div className="discovery">
        <label>
          <Monitor className="icon" />
          <select
            aria-label="Agent environment"
            value={distro || ''}
            onChange={(event) => scan(event.target.value || undefined)}
          >
            <option value="">This device</option>
            {distros.map((d) => (
              <option key={d} value={d}>
                WSL · {d}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="text-btn" onClick={() => scan(distro)}>
          <RefreshCw className="icon" />
          Scan again
        </button>
      </div>
      {distros.length > 0 && (
        <p className="help">
          Scanning WSL can start the selected distribution.
        </p>
      )}
      <h3>Built-in agents</h3>
      <div className="builtins">
        {(['codex', 'claude', 'opencode', 'cursor'] as const).map((h) =>
          option(h),
        )}
      </div>
      <h3>Other sources</h3>
      <div className="others">
        {option('jsonl', 'Map conversation fields from local JSONL files.')}
        {!distro &&
          option('acp', 'Connect a local agent using Agent Client Protocol.')}
      </div>
    </>
  );
}
