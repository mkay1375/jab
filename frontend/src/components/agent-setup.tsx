import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, Pencil, ShieldCheck, X } from 'lucide-react';
import { request, post } from '../lib/api.ts';
import {
  exampleMapping,
  harnessNames,
  environmentId,
  type CommandConfig,
  type Harness,
  type Preview,
} from '../lib/agents.ts';
import type { Instance } from '../lib/types.ts';
import { AgentMark, AgentLabel } from './agent-mark.tsx';
import { AgentPreview } from './agent-preview.tsx';
import { AgentChooser } from './agent-chooser.tsx';
import { CommandFields, MappingFields } from './agent-fields.tsx';
import { Button } from './ui/button.tsx';

type Folder = { home: string; grant: string };
const blankCommand: CommandConfig = {
  version: 1,
  executable: '',
  args: [],
  readOnlyLoad: false,
};

export function AgentSetup({
  active,
  manual,
  distros,
  close,
  add,
}: {
  active: Instance[];
  manual: (distro?: string) => void;
  distros: string[];
  close: () => void;
  add: (profile: Instance) => void;
}) {
  const [distro, setDistro] = useState<string>();
  const [detected, setDetected] = useState<Instance[]>([]);
  const [harness, setHarness] = useState<Harness>();
  const [selected, setSelected] = useState<Instance>();
  const [name, setName] = useState('');
  const [mapping, setMapping] = useState(exampleMapping);
  const [command, setCommand] = useState(blankCommand);
  const [trusted, setTrusted] = useState(false);
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const custom = harness === 'jsonl' || harness === 'acp';
  const review = custom && !!preview;
  const env = distro ? 'wsl:' + distro : 'local';
  const available = detected.filter((i) => (i.harness ?? 'codex') === harness);
  const config =
    harness === 'jsonl' ? mapping : harness === 'acp' ? command : undefined;

  useLayoutEffect(() => {
    heading.current?.focus();
    if (body.current) body.current.scrollTop = 0;
  }, [harness, review]);
  async function run(operation: () => Promise<() => void>) {
    const id = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const apply = await operation();
      if (sequence.current === id) apply();
    } catch (e) {
      if (sequence.current === id)
        setError(
          e instanceof Error ? e.message : 'Could not check the source.',
        );
    } finally {
      if (sequence.current === id) setBusy(false);
    }
  }
  function scan(next?: string) {
    setDistro(next);
    setDetected([]);
    void run(async () => {
      const { profiles } = await request<{ profiles: Instance[] }>(
        '/api/agents/detect',
        post({ distro: next }),
      );
      return () =>
        setDetected(
          profiles.filter(
            (p) =>
              !p.id &&
              !active.some(
                (a) =>
                  environmentId(a) === environmentId(p) &&
                  (a.harness ?? 'codex') === (p.harness ?? 'codex') &&
                  a.home === p.home,
              ),
          ),
        );
    });
  }
  useEffect(() => {
    scan();
    return () => {
      sequence.current++;
    };
  }, []);
  function back() {
    setError('');
    if (review) {
      setPreview(undefined);
      setTrusted(false);
      return;
    }
    if (!harness) {
      close();
      return;
    }
    setPreview(undefined);
    setSelected(undefined);
    setName('');
    setHarness(undefined);
    setPath('');
    setMapping(exampleMapping);
    setCommand(blankCommand);
    setTrusted(false);
  }
  function check(profile?: Instance) {
    if (harness === 'acp' && !trusted) return;
    setPreview(undefined);
    void run(async () => {
      const result = await request<Preview>(
        harness === 'acp' ? '/api/agents/check' : '/api/agents/preview',
        post(
          harness === 'acp'
            ? { harness, config, trusted: true }
            : {
                harness: profile?.harness ?? harness ?? 'codex',
                home: profile?.home,
                distro,
                grant: profile?.grant,
                config,
              },
        ),
      );
      return () => setPreview(result);
    });
  }
  function select(profile: Instance) {
    setSelected(profile);
    setName(profile.name);
    check(profile);
  }
  function choose(key: Harness) {
    setError('');
    setHarness(key);
    const first = detected.find((i) => (i.harness ?? 'codex') === key);
    if (first) select(first);
    else setName(key === 'jsonl' ? 'Local agent' : harnessNames[key]);
  }
  function browse() {
    if (!harness) return;
    void run(async () => {
      const folder = await request<Folder | null>(
        '/api/agents/folder',
        post({ harness, distro, home: distro ? path : undefined }),
      );
      return () => {
        if (!folder) return;
        if (
          active.some(
            (i) =>
              environmentId(i) === env &&
              (i.harness ?? 'codex') === harness &&
              i.home === folder.home,
          )
        ) {
          setError('That folder is already in Agents. Edit its profile there.');
          return;
        }
        const profile: Instance = {
          ...folder,
          id: '',
          harness,
          name: name || harnessNames[harness],
          custom: true,
          enabled: true,
          distro,
        };
        if (custom) setSelected(profile);
        else {
          setDetected((rows) => [
            profile,
            ...rows.filter(
              (i) => i.harness !== harness || i.home !== folder.home,
            ),
          ]);
          select(profile);
        }
      };
    });
  }
  const canAdd =
    preview &&
    preview.health.state !== 'error' &&
    preview.capabilities.list &&
    (harness === 'acp' ||
      (harness === 'cursor' && preview.sessions.length > 0) ||
      (preview.capabilities.history &&
        !['unavailable', 'unsupported'].includes(preview.health.history))) &&
    (harness === 'codex' || !!preview.proof);
  const displayName = (
    <label>
      Display name
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
        maxLength={80}
      />
    </label>
  );
  const folder = (
    <div className="directory">
      {distro && (
        <label>
          Absolute Linux folder
          <input
            value={path}
            placeholder="/path/to/profile"
            onChange={(e) => {
              setPath(e.target.value);
              setSelected(undefined);
              setPreview(undefined);
            }}
          />
        </label>
      )}
      <button
        type="button"
        className="text-btn"
        onClick={browse}
        disabled={!!distro && !path.startsWith('/')}
      >
        <FolderOpen className="icon" />
        {distro ? 'Use folder' : 'Choose folder'}
      </button>
    </div>
  );
  const title = review
    ? harness === 'acp'
      ? 'Agent access'
      : 'Preview conversations'
    : harness
      ? harnessNames[harness]
      : 'Add agent';
  const submit = preview
    ? 'Add profile'
    : harness === 'acp'
      ? 'Check access'
      : 'Preview';
  return (
    <form
      id="agent-setup"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !harness || !name.trim()) return;
        if (!preview) {
          if (selected || harness === 'acp') check(selected);
          return;
        }
        if (!canAdd) return;
        add({
          ...selected,
          id: '',
          custom: true,
          enabled: true,
          harness,
          distro,
          name: name.trim(),
          config,
          health: preview.health,
          capabilities: preview.capabilities,
          proof: preview.proof,
        });
      }}
    >
      <header>
        <Button
          type="button"
          variant="icon"
          aria-label="Back"
          disabled={busy}
          onClick={back}
        >
          <ArrowLeft className="icon" />
        </Button>
        {harness && <AgentMark harness={harness} />}
        <h1 id="agent-title" ref={heading} tabIndex={-1}>
          <AgentLabel harness={harness}>{title}</AgentLabel>
        </h1>
        <Button
          type="button"
          variant="icon"
          aria-label="Close setup"
          onClick={close}
        >
          <X className="icon" />
        </Button>
      </header>
      <div ref={body} className="body">
        <fieldset disabled={busy}>
          {!harness ? (
            <AgentChooser
              {...{ active, distros, distro, busy, scan, choose }}
              candidates={detected}
            />
          ) : review ? (
            <>
              <p className="subtitle">
                {name} · {selected?.home || command.executable}
              </p>
              <AgentPreview preview={preview} mapped={harness === 'jsonl'} />
              <button type="button" className="text-btn" onClick={back}>
                <Pencil className="icon" />
                {harness === 'jsonl' ? 'Edit mapping' : 'Edit command'}
              </button>
            </>
          ) : harness === 'acp' ? (
            <CommandFields
              {...{ command, trusted, setTrusted }}
              name={displayName}
              change={setCommand}
            />
          ) : harness === 'jsonl' ? (
            <MappingFields
              name={displayName}
              value={mapping}
              onChange={setMapping}
              folder={
                <div className="split directory">
                  <div>
                    JSONL folder
                    <span className="help path">
                      {selected?.home || 'Choose a folder to preview'}
                    </span>
                  </div>
                  {folder}
                </div>
              }
            />
          ) : (
            <>
              <div className="split profiles-head">
                <h3>Profiles {distro ? 'in ' + distro : 'on this device'}</h3>
                {!distro && folder}
              </div>
              {distro && folder}
              <div id="options">
                {available.map((profile) => (
                  <label key={profile.home} className="radio-row">
                    <input
                      type="radio"
                      name="profile"
                      checked={selected === profile}
                      onChange={() => select(profile)}
                    />
                    <span className="copy">
                      <strong>{profile.name}</strong>
                      <span className="help path">{profile.home}</span>
                    </span>
                  </label>
                ))}
              </div>
              {!available.length && (
                <p className="notice">
                  No new profiles found. Choose the agent’s data folder or
                  manage an existing profile in Agents.
                </p>
              )}
              {harness === 'codex' && (
                <button
                  type="button"
                  id="add-instance"
                  className="text-btn"
                  onClick={() => manual(distro)}
                >
                  Add Codex instance manually
                </button>
              )}
              {selected && <div className="name-field">{displayName}</div>}
              {preview && (
                <AgentPreview
                  preview={preview}
                  summaryOnly={harness === 'codex'}
                />
              )}
            </>
          )}
        </fieldset>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <span className="footnote" role="status">
          <ShieldCheck className="icon" />
          {busy
            ? 'Checking source…'
            : !harness
              ? 'JAB reads conversations without starting tasks.'
              : harness === 'acp' && !preview
                ? 'JAB won’t send prompts or grant permissions.'
                : harness === 'jsonl' && !preview
                  ? 'JAB reads only the folder you choose.'
                  : 'Sync starts when you save settings.'}
        </span>
        <Button type="button" onClick={close}>
          Cancel
        </Button>
        {harness && (
          <Button
            type="submit"
            variant="primary"
            disabled={
              busy ||
              !name.trim() ||
              (preview
                ? !canAdd
                : harness === 'acp'
                  ? !trusted || !command.executable.trim()
                  : !selected)
            }
          >
            {submit}
          </Button>
        )}
      </footer>
    </form>
  );
}
