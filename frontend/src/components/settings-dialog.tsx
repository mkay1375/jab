import { invoke } from '@tauri-apps/api/core';
import { desktop } from '../lib/desktop.ts';
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { Icon } from './icon.tsx';
import { Button } from './ui/button.tsx';
import { post, request } from '../lib/api.ts';
import { useNativeDialog } from '../lib/native-dialog.ts';
import {
  savePreferences,
  type BrowserPreferences,
} from '../lib/preferences.ts';
import type {
  AutoResolveSettings,
  BoardSnapshot,
  BriefingSettings,
  Instance,
} from '../lib/types.ts';

import { CircleArrowUp, Sunrise, Plug, Layers, Trash2 } from 'lucide-react';
import {
  GeneralPanel,
  BriefingPanel,
  briefingOff,
  AutoPanel,
  defaults,
  type AutoResolveDraft,
} from './settings-panels.tsx';
import { McpPanel, mcpDraft } from './mcp-panel.tsx';
import { UpdatesPanel, useUpdates } from './updates-panel.tsx';
import '../settings.css';
import { AgentSetup } from './agent-setup.tsx';
import { AgentMark, AgentLabel } from './agent-mark.tsx';
import {
  Capabilities as ProfileCapabilities,
  Health,
} from './agent-preview.tsx';
import {
  isCodex,
  environmentId,
  environmentName,
  harnessNames,
  profileState,
} from '../lib/agents.ts';

interface SettingsDialogProps extends BrowserPreferences {
  board: BoardSnapshot | undefined;
  open: boolean;
  initialTab?: Tab;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onPreferencesChange: (preferences: BrowserPreferences) => void;
  notify: (message: string) => void;
}

const sections = {
  general: { label: 'General', icon: <Icon name="filter" /> },
  auto: { label: 'Auto-resolve', icon: <Icon name="clock-check" /> },
  instances: { label: 'Agents', icon: <Layers className="icon" /> },
  briefing: { label: 'Daily briefing', icon: <Sunrise className="icon" /> },
  mcp: { label: 'MCP', icon: <Plug className="icon" /> },
  updates: { label: 'Updates', icon: <CircleArrowUp className="icon" /> },
};
type Tab = keyof typeof sections;
const tabs = (Object.keys(sections) as Tab[]).filter(
  (id) => desktop || id !== 'updates',
);
const compact = () => matchMedia('(max-width: 700px)').matches;

interface Capabilities {
  os: string;
  terminal: string | null;
  desktop: boolean;
  wsl: boolean;
  wslTerminal: boolean;
  socket: boolean;
  notifications: boolean;
  tray: boolean;
  login: boolean;
}
interface InstanceDraft extends Instance {
  key: string;
  removed?: boolean;
}
const instanceDrafts = (instances: Instance[]) =>
  instances.map((instance, index) => ({
    ...instance,
    key: instance.id || `instance-${index}`,
  }));

export function SettingsDialog({
  board,
  open,
  initialTab = 'general',
  onClose,
  onSaved,
  cardClick,
  theme,
  hoverActions,
  soundEnabled,
  runtimeIndicator,
  onPreferencesChange,
  notify,
}: SettingsDialogProps) {
  const [auto, setAuto] = useState<AutoResolveDraft>(defaults);
  const [mcp, setMcp] = useState(() => mcpDraft(board));
  const [briefing, setBriefing] = useState<BriefingSettings>(briefingOff);
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [distros, setDistros] = useState<string[]>();
  const [listing, setListing] = useState(false);
  const [instances, setInstances] = useState<InstanceDraft[]>([]);
  const [click, setClick] = useState(cardClick);
  const [appearance, setAppearance] = useState(theme);
  const [notifications, setNotifications] = useState<boolean | null>(null);
  const initialNotifications = useRef<boolean | null>(null);
  const [hover, setHover] = useState(hoverActions);
  const [sound, setSound] = useState(soundEnabled);
  const [indicator, setIndicator] = useState(runtimeIndicator);
  const updates = useUpdates(open && desktop);
  const [submitting, setSubmitting] = useState(false);
  // Windows can close JAB during installation, even after reopening Settings.
  const saving =
    submitting ||
    (updates.busy && (!!updates.command || capabilities?.os !== 'macos'));
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('general');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [initial, setInitial] = useState({
    cardClick,
    theme,
    hoverActions,
    soundEnabled,
    runtimeIndicator,
    mcp: mcpDraft(board),
    briefing: board?.briefing || briefingOff,
    auto: { ...defaults, ...board?.autoResolve },
    instances: instanceDrafts(board?.instances || []),
  });
  const [retry, setRetry] = useState(false);
  const savingRef = useRef(false);
  const latest = useRef({
    board,
    cardClick,
    theme,
    hoverActions,
    soundEnabled,
    runtimeIndicator,
  });
  latest.current = {
    board,
    cardClick,
    theme,
    hoverActions,
    soundEnabled,
    runtimeIndicator,
  };
  const taskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (open && tab === 'instances')
      for (const task of board?.tasks ?? [])
        counts.set(task.instanceId, (counts.get(task.instanceId) ?? 0) + 1);
    return counts;
  }, [open, tab, board?.tasks]);
  const [setup, setSetup] = useState(false);
  async function listDistros() {
    setListing(true);
    setError('');
    try {
      setDistros(await invoke<string[]>('wsl_distros'));
    } catch {
      setError(
        'Could not list WSL distributions. You can still add local profiles.',
      );
    } finally {
      setListing(false);
    }
  }

  const [reconnecting, setReconnecting] = useState('');
  function closeSetup() {
    setSetup(false);
    requestAnimationFrame(() => focus('add-agent'));
  }
  const dialog = useNativeDialog(
    open,
    () => {
      if (setup) closeSetup();
      else if (browsing && compact()) {
        flushSync(() => setBrowsing(false));
        focus('sections-open');
      } else onClose();
    },
    !submitting,
  );
  function focus(id: string) {
    dialog.ref.current?.querySelector<HTMLElement>('#' + id)?.focus();
  }
  async function reconnect(id: string) {
    setReconnecting(id);
    setError('');
    try {
      await request('/api/agents/reconnect', post({ id }));
      await onSaved();
      notify('Reconnecting profile…');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reconnect.');
    } finally {
      setReconnecting('');
    }
  }

  const nextInstance = useRef(0);
  useLayoutEffect(() => {
    setBrowsing(false);
    if (!open) return;
    const current = latest.current;
    setInitial({
      cardClick: current.cardClick,
      theme: current.theme,
      hoverActions: current.hoverActions,
      soundEnabled: current.soundEnabled,
      runtimeIndicator: current.runtimeIndicator,
      mcp: mcpDraft(current.board),
      briefing: current.board?.briefing || briefingOff,
      auto: { ...defaults, ...current.board?.autoResolve },
      instances: instanceDrafts(current.board?.instances || []),
    });
    setSetup(false);
    setTab(tabs.includes(initialTab) ? initialTab : 'general');
    setMcp(mcpDraft(current.board));
    setBriefing(current.board?.briefing || briefingOff);
    setExpanded(new Set());
    setRetry(false);
    dialog.ref.current
      ?.querySelectorAll('[role=region], .settings-sidebar')
      .forEach((panel) => (panel.scrollTop = 0));
    dialog.ref.current
      ?.querySelectorAll('details')
      .forEach((details) => (details.open = false));
    focus(compact() ? 'pane-title' : 'settings-title');
    setAuto({ ...defaults, ...current.board?.autoResolve });
    setInstances(instanceDrafts(current.board?.instances || []));
    setClick(current.cardClick);
    setAppearance(current.theme);
    setHover(current.hoverActions);
    setSound(current.soundEnabled);
    setIndicator(current.runtimeIndicator);
    setError('');
    if (!desktop) return;
    let cancelled = false;
    setDistros(undefined);
    void invoke<Capabilities>('capabilities').then(
      (result) => {
        if (!cancelled) setCapabilities(result);
      },
      () => {
        if (!cancelled) setError('Could not check desktop integrations.');
      },
    );
    setNotifications(null);
    initialNotifications.current = null;
    void invoke<boolean>('notifications').then(
      (enabled) => {
        if (cancelled) return;
        initialNotifications.current = enabled;
        setNotifications(enabled);
      },
      () => {
        if (!cancelled) setError('Could not load notification settings.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, initialTab]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = open ? appearance : theme;
  }, [open, appearance, theme]);

  const active = instances.filter((instance) => !instance.removed);
  const syncing = active.filter((instance) => instance.enabled).length;
  const savedSources = active.filter(
    (instance) =>
      isCodex(instance) &&
      instance.id &&
      instance.enabled &&
      initial.instances.some(
        (saved) =>
          saved.id === instance.id &&
          saved.enabled &&
          saved.home === instance.home &&
          saved.socket === instance.socket &&
          saved.distro === instance.distro,
      ),
  );
  const sameSources =
    savedSources.length ===
      active.filter((i) => isCodex(i) && i.enabled).length &&
    savedSources.length ===
      initial.instances.filter(
        (instance) => isCodex(instance) && instance.enabled,
      ).length;
  // Saving an appearance or model edit alongside instance changes must
  // never extend a previous sharing grant to newly enabled homes.
  const generators = savedSources.filter((instance) => !instance.distro);
  const effectiveBriefing = generators.some(
    (instance) => instance.id === briefing.instanceId,
  )
    ? { ...briefingOff, ...briefing, other: briefing.other && sameSources }
    : briefingOff;
  // Pausing or relocating the last shared source revokes access. Never
  // substitute another syncing instance for one the user selected.
  const instanceIds = mcp.instanceIds.filter((id) =>
    savedSources.some((source) => source.id === id),
  );
  const effectiveMcp = {
    ...mcp,
    instanceIds,
    enabled: mcp.enabled && (!mcp.instanceIds.length || !!instanceIds.length),
  };
  const missingSource = effectiveMcp.enabled && !instanceIds.length;
  const originalBriefing = { ...briefingOff, ...initial.briefing };
  const changed = {
    updates: updates.changed,
    mcp: (Object.keys(mcp) as (keyof typeof mcp)[]).filter(
      (key) =>
        JSON.stringify(effectiveMcp[key]) !== JSON.stringify(initial.mcp[key]),
    ).length,
    briefing: (Object.keys(briefingOff) as (keyof BriefingSettings)[]).filter(
      (key) => effectiveBriefing[key] !== originalBriefing[key],
    ).length,
    general: [
      click !== initial.cardClick,
      appearance !== initial.theme,
      hover !== initial.hoverActions,
      sound !== initial.soundEnabled,
      indicator !== initial.runtimeIndicator,
      notifications !== initialNotifications.current,
      auto.showGenerated !== initial.auto.showGenerated,
    ].filter(Boolean).length,
    auto: (Object.keys(defaults) as (keyof AutoResolveSettings)[]).filter(
      (key) =>
        key !== 'showGenerated' &&
        String(auto[key]) !== String(initial.auto[key]),
    ).length,
    instances: instances.filter(
      (instance, index) =>
        instance.removed ||
        !instance.id ||
        (['name', 'enabled', 'home', 'profile', 'socket'] as const).some(
          (field) =>
            (instance[field] ?? '') !==
            (initial.instances[index]?.[field] ?? ''),
        ),
    ).length,
  };
  const count = Object.values(changed).reduce((sum, n) => sum + n, 0);
  function edit(key: string, show: boolean) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (show) next.add(key);
      else next.delete(key);
      return next;
    });
  }
  function addInstance(distro?: string) {
    const key = 'added-' + ++nextInstance.current;
    flushSync(() => {
      setInstances((previous) => [
        ...previous,
        {
          key,
          id: '',
          name: distro ? 'Codex' : '',
          enabled: true,
          custom: true,
          distro,
        },
      ]);
      edit(key, true);
    });
    const row = dialog.ref.current?.querySelector('.instance-row:last-child');
    row
      ?.querySelector<HTMLInputElement>('[name=name]')
      ?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'nearest' });
  }
  const changeInstance = (
    key: string,
    field: keyof Instance | 'removed',
    value: string | boolean,
  ) =>
    setInstances((previous) =>
      previous.map((instance) =>
        instance.key === key ? { ...instance, [field]: value } : instance,
      ),
    );
  function toggleRemoval(profile: InstanceDraft) {
    const { id, key, removed } = profile;
    flushSync(() => {
      if (id) changeInstance(key, 'removed', !removed);
      else setInstances((rows) => rows.filter((i) => i.key !== key));
    });
    document
      .getElementById(!id ? 'add-agent' : (removed ? 'remove-' : 'undo-') + key)
      ?.focus();
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || saving) return;
    if (missingSource) {
      setBrowsing(false);
      setTab('mcp');
      return;
    }
    const invalid =
      event.currentTarget.querySelector<HTMLInputElement>('input:invalid');
    if (invalid) {
      const panel = invalid.closest('[role=region]')!;
      const row = invalid.closest<HTMLElement>('.instance-row');
      flushSync(() => {
        setBrowsing(false);
        setTab(panel.id as Tab);
        if (row?.dataset.key) edit(row.dataset.key, true);
      });
      const details = invalid.closest('details');
      if (details) details.open = true;
      invalid.reportValidity();
      return;
    }
    savingRef.current = true;
    setSubmitting(true);
    setError('');
    const preferences = {
      cardClick: click,
      theme: appearance,
      hoverActions: hover,
      soundEnabled: sound,
      runtimeIndicator: indicator,
    };
    // Skip unrelated writes for updater-only edits, but retry uncertain board saves.
    const saveBoard = count > changed.updates || retry;
    try {
      if (saveBoard) {
        const saved = await request<{ instances: Instance[] } | undefined>(
          '/api/instances',
          post(
            active.map((instance) => ({
              id: instance.id,
              name: instance.name,
              harness: instance.harness,
              config: instance.config,
              grant: instance.grant,
              proof: instance.proof,
              enabled: instance.enabled,
              ...(instance.custom
                ? {
                    home: instance.home,
                    distro: instance.distro ?? undefined,
                    profile: instance.profile,
                    socket: instance.socket,
                  }
                : {}),
            })),
          ),
        );
        // A later settings write may fail. Retry with the assigned IDs instead of replaying grants.
        if (saved?.instances && active.some((i) => !i.id))
          setInstances(instanceDrafts(saved.instances));
        await request(
          '/api/settings',
          post({
            autoResolve: {
              ...auto,
              delaySeconds: Number(auto.delaySeconds),
              generatedDelaySeconds: Number(auto.generatedDelaySeconds),
              shortTaskSeconds: Number(auto.shortTaskSeconds),
              maxUserMessages: Number(auto.maxUserMessages),
            },
          }),
        );
        if (changed.briefing) {
          await request('/api/briefing/settings', post(effectiveBriefing));
        }
        await savePreferences(initial, preferences);
        if (
          notifications !== null &&
          notifications !== initialNotifications.current
        ) {
          await invoke('notifications', { value: notifications }).catch(
            (error: unknown) => {
              throw new Error(String(error));
            },
          );
          initialNotifications.current = notifications;
        }
        if (changed.mcp) {
          await request('/api/mcp/settings', post(effectiveMcp));
        }
      }
      if (changed.updates) await updates.save();
      if (saveBoard) onPreferencesChange(preferences);
      onClose();
      await onSaved();
      notify('Settings saved.');
    } catch (failure) {
      setRetry(saveBoard);
      setError(
        failure instanceof Error
          ? failure.message
          : 'Settings could not be saved.',
      );
    } finally {
      savingRef.current = false;
      setSubmitting(false);
    }
  }
  const field = (
    instance: InstanceDraft,
    name: 'name' | 'home' | 'profile' | 'socket',
    caption: string,
    placeholder = '',
  ) => (
    <label className="field" key={name}>
      {caption}
      <span className="input">
        <input
          type="text"
          name={name}
          pattern={
            name === 'name'
              ? '.*\\S.*'
              : instance.distro ||
                  (capabilities && capabilities.os !== 'windows')
                ? '/.*'
                : undefined
          }
          title={
            name === 'name' ? 'Enter a display name' : 'Enter an absolute path'
          }
          placeholder={placeholder}
          required={name === 'name' || (name === 'home' && !instance.distro)}
          maxLength={name === 'name' ? 80 : 4096}
          value={instance[name] || ''}
          disabled={saving}
          onChange={(event) =>
            changeInstance(instance.key, name, event.target.value)
          }
        />
      </span>
    </label>
  );
  return (
    <dialog
      id="settings-dialog"
      aria-labelledby={setup ? 'agent-title' : 'settings-title'}
      {...dialog}
    >
      {open && setup && (
        <AgentSetup
          active={active}
          distros={distros || []}
          close={closeSetup}
          manual={(distro) => {
            flushSync(() => setSetup(false));
            addInstance(distro);
          }}
          add={(profile) => {
            const key = 'added-' + ++nextInstance.current;
            setInstances((previous) => [...previous, { ...profile, key }]);
            closeSetup();
            requestAnimationFrame(() =>
              dialog.ref.current
                ?.querySelector('.instance-row:last-child')
                ?.scrollIntoView?.({ block: 'nearest' }),
            );
          }}
        />
      )}
      <form
        id="settings-form"
        hidden={setup}
        noValidate
        onSubmit={(event) => void save(event)}
        data-browsing={browsing}
        aria-busy={submitting || undefined}
      >
        <aside className="settings-sidebar">
          <div className="sidebar-heading">
            <h1 id="settings-title" tabIndex={-1}>
              Board settings
            </h1>
            <Button
              className="compact"
              variant="icon"
              type="button"
              aria-label="Close settings"
              disabled={submitting}
              onClick={onClose}
            >
              <Icon name="close" />
            </Button>
          </div>
          <nav id="settings-sections" aria-label="Settings sections">
            {tabs.map((id, index) => {
              const pending = id === 'updates' && updates.pending;
              return (
                <button
                  type="button"
                  key={id}
                  id={'tab-' + id}
                  aria-current={tab === id ? 'page' : undefined}
                  aria-controls={id}
                  className={changed[id] ? 'changed' : ''}
                  aria-description={
                    changed[id]
                      ? 'Unsaved changes'
                      : pending
                        ? 'Update available'
                        : undefined
                  }
                  onClick={() => {
                    flushSync(() => {
                      setTab(id);
                      setBrowsing(false);
                    });
                    if (compact()) focus('pane-title');
                  }}
                  onKeyDown={(event) => {
                    const previous = (index + tabs.length - 1) % tabs.length;
                    const next = (index + 1) % tabs.length;
                    const target = (
                      {
                        ArrowUp: previous,
                        ArrowDown: next,
                        ArrowLeft: previous,
                        ArrowRight: next,
                        Home: 0,
                        End: tabs.length - 1,
                      } as Record<string, number>
                    )[event.key];
                    if (target === undefined) return;
                    event.preventDefault();
                    if (!compact()) setTab(tabs[target]);
                    focus('tab-' + tabs[target]);
                  }}
                >
                  {sections[id].icon}
                  {sections[id].label}
                  {(changed[id] > 0 || pending) && (
                    <span className="section-dot" aria-hidden="true" />
                  )}
                  <span className="compact" aria-hidden="true">
                    <Icon name="chevron" />
                  </span>
                </button>
              );
            })}
          </nav>
          <div className="settings-brand">
            <span className="logo">
              <Icon name="logo" />
            </span>
            jab.
            {updates.version && (
              <span className="muted">v{updates.version}</span>
            )}
          </div>
        </aside>
        <header>
          <Button
            variant="icon"
            id="sections-open"
            className="compact"
            type="button"
            aria-label="Show settings sections"
            aria-controls="settings-sections"
            onClick={() => {
              flushSync(() => setBrowsing(true));
              focus('tab-' + tab);
            }}
          >
            <Icon name="sidebar" />
          </Button>
          <h2 id="pane-title" tabIndex={-1}>
            {sections[tab].label}
          </h2>
          <Button
            variant="icon"
            id="close-settings"
            type="button"
            aria-label="Close settings"
            disabled={submitting}
            onClick={onClose}
          >
            <Icon name="close" />
          </Button>
        </header>
        <section
          id="general"
          role="region"
          hidden={tab !== 'general'}
          aria-labelledby="tab-general"
        >
          <GeneralPanel
            {...{
              appearance,
              setAppearance,
              indicator,
              setIndicator,
              click,
              setClick,
              hover,
              setHover,
              sound,
              setSound,
              notifications,
              setNotifications,
              saving,
            }}
            showGenerated={auto.showGenerated}
            setShowGenerated={(showGenerated) =>
              setAuto({ ...auto, showGenerated })
            }
            initialNotifications={initialNotifications.current}
            available={capabilities?.notifications !== false}
          />
        </section>
        <section
          id="auto"
          role="region"
          hidden={tab !== 'auto'}
          aria-labelledby="tab-auto"
        >
          <AutoPanel
            {...{ auto, setAuto, saving }}
            initial={initial.auto}
            onVisibility={() => {
              flushSync(() => setTab('general'));
              dialog.ref.current
                ?.querySelector<HTMLInputElement>('#show-generated')
                ?.focus();
            }}
          />
        </section>
        <section
          id="instances"
          role="region"
          hidden={tab !== 'instances'}
          aria-labelledby="tab-instances"
        >
          <div className="instance-head">
            <div>
              <h3>Agent profiles</h3>
              <span className="help" aria-live="polite">
                {syncing} of {active.length}{' '}
                {changed.instances ? 'will sync after saving' : 'syncing'}
              </span>
            </div>
            <Button
              type="button"
              id="add-agent"
              disabled={saving}
              onClick={() => {
                if (capabilities?.wsl && !distros && !listing)
                  void listDistros();
                setSetup(true);
              }}
            >
              <Icon name="plus" />
              Add agent
            </Button>
          </div>
          {capabilities?.os === 'windows' &&
            (capabilities.wsl ? (
              <>
                <button
                  type="button"
                  className="instance-action"
                  disabled={saving || listing}
                  onClick={() => void listDistros()}
                >
                  {listing ? 'Checking WSL…' : 'List WSL distributions'}
                </button>
                {!capabilities.wslTerminal && (
                  <p className="help">
                    Install Windows Terminal to open WSL folders in a terminal.
                  </p>
                )}
                {distros && (
                  <p className="help">
                    {distros.length
                      ? 'Choose a distribution to sync when you save. Sync can start the distribution.'
                      : 'No installed WSL distributions found.'}
                  </p>
                )}
                {distros?.map((distro) => (
                  <button
                    className="instance-action"
                    type="button"
                    key={distro}
                    disabled={
                      saving ||
                      active.some((i) => isCodex(i) && i.distro === distro)
                    }
                    onClick={() => addInstance(distro)}
                  >
                    {active.some((i) => isCodex(i) && i.distro === distro)
                      ? 'Added '
                      : 'Add '}
                    {distro}
                  </button>
                ))}
              </>
            ) : (
              <p className="help">
                WSL is unavailable. Native Windows profiles can still sync.
              </p>
            ))}
          <div id="profiles">
            {instances.map((instance) => {
              const { key, custom } = instance;
              const name = instance.name.trim() || 'New instance';
              const profileName =
                harnessNames[instance.harness ?? 'codex'] +
                ' · ' +
                name +
                (instance.distro ? ' · ' + instance.distro : '');
              const current = board?.instances.find(
                (i) => i.id === instance.id,
              );
              const diagnostics = current || instance;
              const issue = board?.sources[instance.id];
              const state = profileState(
                { ...diagnostics, enabled: instance.enabled },
                issue,
              );
              const count = taskCounts.get(instance.id) ?? 0;
              const editing = expanded.has(key);
              const toggle = {
                'aria-expanded': editing,
                'aria-controls': 'edit-' + key,
                onClick: () => edit(key, !editing),
              };
              return instance.removed ? (
                <div className="removed" key={key}>
                  {profileName} will be removed when you save.
                  <button
                    type="button"
                    disabled={saving}
                    className="text-btn"
                    id={'undo-' + key}
                    aria-label={'Undo removal of ' + profileName}
                    onClick={() => toggleRemoval(instance)}
                  >
                    Undo
                  </button>
                </div>
              ) : (
                <div
                  className="instance-row"
                  data-id={instance.id}
                  data-key={key}
                  key={key}
                >
                  <div className="instance-line">
                    <button type="button" className="instance-name" {...toggle}>
                      <AgentMark harness={instance.harness} />
                      <span className="copy">
                        <AgentLabel harness={instance.harness}>
                          <strong>
                            {harnessNames[instance.harness ?? 'codex']} · {name}
                          </strong>
                        </AgentLabel>
                        <span className="help">
                          <span>
                            {environmentName(environmentId(instance))}
                          </span>
                          {instance.id &&
                            ' · ' + count + (count === 1 ? ' chat' : ' chats')}
                          {diagnostics.capabilities?.list &&
                            !diagnostics.capabilities.history &&
                            ' · Titles only'}
                        </span>
                      </span>
                    </button>
                    <label className="flex muted small">
                      <span className="sync-text" data-state={state}>
                        {state}
                      </span>
                      <input
                        className="switch"
                        type="checkbox"
                        role="switch"
                        aria-label={'Sync ' + profileName}
                        checked={instance.enabled}
                        disabled={saving}
                        onChange={(event) =>
                          changeInstance(key, 'enabled', event.target.checked)
                        }
                      />
                    </label>
                    <Button
                      variant="icon"
                      type="button"
                      aria-label={'Edit ' + profileName}
                      {...toggle}
                    >
                      <Icon name="rename" />
                    </Button>
                  </div>
                  <div
                    className="instance-edit"
                    id={'edit-' + key}
                    hidden={!editing}
                  >
                    {field(instance, 'name', 'Display name')}
                    <Health {...diagnostics} />
                    {issue && issue !== diagnostics.health?.error && (
                      <span className="help">{issue}</span>
                    )}
                    <ProfileCapabilities {...diagnostics} />
                    {!isCodex(instance) && (
                      <div className="help path">
                        {instance.home}
                        {instance.config && (
                          <pre className="record">
                            {JSON.stringify(instance.config, null, 2)}
                          </pre>
                        )}
                        To change this source, remove it and add a new profile.
                      </div>
                    )}
                    {instance.id && (
                      <button
                        type="button"
                        className="instance-action"
                        disabled={
                          !!reconnecting ||
                          saving ||
                          !instance.enabled ||
                          !current?.enabled
                        }
                        aria-label={'Reconnect ' + profileName}
                        onClick={() => void reconnect(instance.id)}
                      >
                        {reconnecting === instance.id
                          ? 'Reconnecting…'
                          : 'Reconnect'}
                      </button>
                    )}
                    {custom && isCodex(instance) && (
                      <>
                        {field(
                          instance,
                          'home',
                          instance.distro
                            ? 'Linux Codex home (optional)'
                            : 'Codex home',
                          instance.distro
                            ? '~/.codex'
                            : capabilities?.os === 'windows'
                              ? 'C:\\Users\\Demo\\.codex'
                              : '/path/to/codex-home',
                        )}
                        {!instance.distro &&
                          (capabilities?.desktop !== false ||
                            capabilities?.socket !== false) && (
                            <details>
                              <summary>
                                <Icon name="chevron" />
                                Optional connections
                              </summary>
                              {capabilities?.desktop !== false &&
                                field(
                                  instance,
                                  'profile',
                                  'Desktop profile folder (optional)',
                                  '/path/to/desktop-profile',
                                )}
                              {capabilities?.socket !== false &&
                                field(
                                  instance,
                                  'socket',
                                  'App Server socket (optional)',
                                  '/path/to/app-server.sock',
                                )}
                            </details>
                          )}
                      </>
                    )}
                    {custom && (
                      <>
                        <button
                          className="text-btn"
                          type="button"
                          disabled={saving}
                          id={'remove-' + key}
                          aria-label={
                            (isCodex(instance)
                              ? 'Remove instance '
                              : 'Remove profile ') + profileName
                          }
                          onClick={() => toggleRemoval(instance)}
                        >
                          <Trash2 className="icon" />
                          {isCodex(instance)
                            ? 'Remove instance'
                            : 'Remove profile'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="help">
            Pausing or removing a profile keeps your tasks, notes and links on
            the board.
          </p>
          {capabilities && (
            <details className="integrations">
              <summary>
                <Icon name="theme" />
                Desktop integrations{' '}
                <span className="arrow">
                  <Icon name="chevron" />
                </span>
              </summary>
              <p className="help">
                {capabilities.terminal
                  ? 'Terminal opens in ' + capabilities.terminal + '. '
                  : 'No supported terminal found. '}
                {!capabilities.desktop &&
                  'Account-specific Codex links are unavailable. You can still monitor local chats. '}
                {!capabilities.socket && 'App Server sockets are unavailable. '}
                {capabilities.os === 'linux' || !capabilities.tray
                  ? 'Closing the window quits JAB.'
                  : 'Closing hides JAB. Use the tray menu to quit.'}
                {capabilities.tray &&
                  capabilities.login &&
                  ' Open at Login is in the tray menu.'}
              </p>
            </details>
          )}
        </section>
        <section
          id="briefing"
          role="region"
          hidden={tab !== 'briefing'}
          aria-labelledby="tab-briefing"
        >
          <BriefingPanel
            key={String(open)}
            active={open && tab === 'briefing'}
            generators={generators}
            sameSources={sameSources}
            value={effectiveBriefing}
            onChange={setBriefing}
            saving={saving}
          />
        </section>
        <section
          id="mcp"
          role="region"
          hidden={tab !== 'mcp'}
          aria-labelledby="tab-mcp"
        >
          {open && tab === 'mcp' && board && (
            <McpPanel
              board={board}
              value={effectiveMcp}
              sources={savedSources}
              sameSources={sameSources}
              onChange={setMcp}
              saving={saving}
            />
          )}
        </section>
        {desktop && (
          <section
            id="updates"
            role="region"
            hidden={tab !== 'updates'}
            aria-labelledby="tab-updates"
          >
            <UpdatesPanel
              updates={updates}
              saving={submitting}
              dirty={count > 0 || retry}
              windows={capabilities?.os === 'windows'}
            />
          </section>
        )}
        <p
          id="settings-error"
          role="alert"
          hidden={!error && !(missingSource && tab !== 'mcp')}
        >
          {error ||
            (missingSource &&
              'Choose an instance in MCP or turn off MCP access.')}
        </p>
        <footer>
          <span id="changes" role="status">
            {count > 0 && count + ' unsaved change' + (count === 1 ? '' : 's')}
          </span>
          <Button
            type="button"
            id="cancel-settings"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || missingSource || (!count && !retry)}
          >
            {submitting ? 'Saving…' : 'Save settings'}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
