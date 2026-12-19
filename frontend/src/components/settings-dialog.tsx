import { invoke } from '@tauri-apps/api/core';
import { desktop } from '../lib/desktop.ts';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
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
  CardClickPreference,
  Instance,
  ThemePreference,
} from '../lib/types.ts';

interface SettingsDialogProps {
  board: BoardSnapshot | undefined;
  open: boolean;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  cardClick: CardClickPreference;
  theme: ThemePreference;
  soundEnabled: boolean;
  onPreferencesChange: (preferences: BrowserPreferences) => void;
  notify: (message: string) => void;
}

function SettingsSection({
  id,
  title,
  summary,
  expanded,
  active,
  onExpandedChange,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  expanded: boolean;
  active: boolean;
  onExpandedChange: (expanded: boolean) => void;
  children: ReactNode;
}) {
  const section = useRef<HTMLDetailsElement>(null);
  const reveal = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const animation = useRef<Animation | null>(null);
  const from = useRef<{ height: number; opacity: string } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  function settle() {
    if (section.current) section.current.open = expandedRef.current;
    animation.current?.cancel();
    animation.current = null;
    reveal.current?.style.removeProperty('overflow');
    setLeaving(false);
  }
  useLayoutEffect(() => {
    if (!reveal.current || !content.current) return;
    if (!from.current) {
      if (animation.current) settle();
      return;
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.matches || !reveal.current.animate) {
      from.current = null;
      settle();
      return;
    }
    const start = from.current;
    from.current = null;
    animation.current?.cancel();
    reveal.current.style.overflow = 'hidden';
    animation.current = reveal.current.animate(
      [
        { height: `${start.height}px`, opacity: start.opacity },
        {
          height: `${expanded ? content.current.getBoundingClientRect().height : 0}px`,
          opacity: expanded ? 1 : 0,
        },
      ],
      {
        duration: expanded ? 260 : 200,
        easing: 'cubic-bezier(.22,1,.36,1)',
        fill: 'both',
      },
    );
    animation.current.onfinish = settle;
  }, [expanded]);
  useLayoutEffect(() => {
    if (!active) settle();
  }, [active]);
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => {
      if (reduced.matches) settle();
    };
    reduced.addEventListener('change', changed);
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (
              !expandedRef.current ||
              !animation.current ||
              !reveal.current ||
              !content.current
            )
              return;
            const height = reveal.current.getBoundingClientRect().height;
            animation.current.cancel();
            animation.current = reveal.current.animate(
              [
                {
                  height: `${height}px`,
                  opacity: getComputedStyle(reveal.current).opacity,
                },
                {
                  height: `${content.current.getBoundingClientRect().height}px`,
                  opacity: 1,
                },
              ],
              {
                duration: 260,
                easing: 'cubic-bezier(.22,1,.36,1)',
                fill: 'both',
              },
            );
            animation.current.onfinish = settle;
          });
    if (content.current) observer?.observe(content.current);
    return () => {
      reduced.removeEventListener('change', changed);
      observer?.disconnect();
      animation.current?.cancel();
    };
  }, []);
  const toggle = () => {
    const next = !expanded;
    from.current = {
      height: section.current?.open
        ? reveal.current?.getBoundingClientRect().height || 0
        : 0,
      opacity:
        section.current?.open && reveal.current
          ? getComputedStyle(reveal.current).opacity
          : '0',
    };
    if (!next) {
      if (reveal.current?.contains(document.activeElement))
        section.current
          ?.querySelector('summary')
          ?.focus({ preventScroll: true });
      setLeaving(true);
    }
    onExpandedChange(next);
  };
  return (
    <details
      ref={section}
      id={id}
      open={expanded || leaving}
      data-expanded={expanded}
    >
      <summary
        aria-controls={`${id}-content`}
        aria-expanded={expanded}
        onClick={(event) => {
          event.preventDefault();
          toggle();
        }}
      >
        {title}
        <span
          className="settings-summary"
          id={
            id === 'auto-resolve-section'
              ? 'auto-resolve-summary'
              : id === 'instances-section'
                ? 'instances-summary'
                : 'theme-summary'
          }
        >
          {summary}
        </span>
        <Icon name="chevron" />
      </summary>
      <div
        ref={reveal}
        id={`${id}-content`}
        className="settings-section-reveal"
        inert={!expanded && leaving}
      >
        <div
          ref={content}
          className={`settings-section-body${id === 'appearance-section' ? ' settings-appearance' : ''}`}
        >
          {children}
        </div>
      </div>
    </details>
  );
}

const defaults: AutoResolveSettings = {
  enabled: false,
  resolvePulls: true,
  delaySeconds: 30,
  shortTaskSeconds: 120,
  maxUserMessages: 3,
};
type AutoResolveDraft = Omit<
  AutoResolveSettings,
  'delaySeconds' | 'shortTaskSeconds' | 'maxUserMessages'
> & {
  delaySeconds: number | string;
  shortTaskSeconds: number | string;
  maxUserMessages: number | string;
};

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
}
const instanceDrafts = (instances: Instance[]) =>
  instances.map((instance, index) => ({
    ...instance,
    key: instance.id || `instance-${index}`,
  }));

export function SettingsDialog({
  board,
  open,
  onClose,
  onSaved,
  cardClick,
  theme,
  soundEnabled,
  onPreferencesChange,
  notify,
}: SettingsDialogProps) {
  const [auto, setAuto] = useState<AutoResolveDraft>(defaults);
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [distros, setDistros] = useState<string[]>();
  const [listing, setListing] = useState(false);
  const [instances, setInstances] = useState<InstanceDraft[]>([]);
  const [click, setClick] = useState(cardClick);
  const [appearance, setAppearance] = useState(theme);
  const [notifications, setNotifications] = useState<boolean | null>(null);
  const initialNotifications = useRef<boolean | null>(null);
  const [sound, setSound] = useState(soundEnabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [sections, setSections] = useState<Record<string, boolean>>({});
  const savingRef = useRef(false);
  const latest = useRef({ board, cardClick, theme, soundEnabled });
  latest.current = { board, cardClick, theme, soundEnabled };
  const dialog = useNativeDialog(open, onClose, !saving);
  const nextInstance = useRef(0);
  useLayoutEffect(() => {
    if (!open) return;
    const current = latest.current;
    setAuto({ ...(current.board?.autoResolve || defaults) });
    setInstances(instanceDrafts(current.board?.instances || []));
    setClick(current.cardClick);
    setAppearance(current.theme);
    setSound(current.soundEnabled);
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
  }, [open]);
  const showSection = (id: string, expanded = true) =>
    setSections((previous) => ({ ...previous, [id]: expanded }));
  const changeInstance = (
    key: string,
    field: keyof Instance,
    value: string | boolean,
  ) =>
    setInstances((previous) =>
      previous.map((instance) =>
        instance.key === key ? { ...instance, [field]: value } : instance,
      ),
    );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    const preferences = {
      cardClick: click,
      theme: appearance,
      soundEnabled: sound,
    };
    try {
      await request(
        '/api/instances',
        post(
          instances.map((instance) => ({
            id: instance.id,
            name: instance.name,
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
      await request(
        '/api/settings',
        post({
          autoResolve: {
            ...auto,
            delaySeconds: Number(auto.delaySeconds),
            shortTaskSeconds: Number(auto.shortTaskSeconds),
            maxUserMessages: Number(auto.maxUserMessages),
          },
        }),
      );
      await savePreferences({ cardClick, theme, soundEnabled }, preferences);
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
      onPreferencesChange(preferences);
      onClose();
      await onSaved();
      notify('Settings saved.');
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Settings could not be saved.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  const field = (
    instance: InstanceDraft,
    name: 'name' | 'home' | 'profile' | 'socket',
    caption: string,
    placeholder = '',
  ) => (
    <label key={name}>
      {caption}
      <input
        type="text"
        name={name}
        placeholder={placeholder}
        required={name === 'name' || (name === 'home' && !instance.distro)}
        maxLength={name === 'name' ? 80 : 4096}
        value={instance[name] || ''}
        disabled={saving}
        onChange={(event) =>
          changeInstance(instance.key, name, event.target.value)
        }
      />
    </label>
  );
  return (
    <dialog id="settings-dialog" aria-labelledby="settings-title" {...dialog}>
      <form
        id="settings-form"
        onSubmit={(event) => void save(event)}
        aria-busy={saving || undefined}
        onInvalid={(event) => {
          const section = (event.target as HTMLElement).closest('details');
          if (section) flushSync(() => showSection(section.id));
        }}
      >
        <header className="dialog-head">
          <h2 id="settings-title">Board settings</h2>
          <Button
            variant="icon"
            id="close-settings"
            type="button"
            aria-label="Close settings"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close" />
          </Button>
        </header>
        <div className="dialog-body settings-body">
          <fieldset
            className="card-click-settings"
            id="card-click-settings"
            aria-describedby="card-click-help card-click-fallback"
          >
            <legend>When I click a task card</legend>
            <p className="settings-help" id="card-click-help">
              Choose where a card or list row opens.
            </p>
            <div className="card-click-choices">
              <label className="card-click-choice">
                <input
                  id="card-click-details"
                  type="radio"
                  name="cardClick"
                  value="details"
                  checked={click === 'details'}
                  disabled={saving}
                  onChange={() => setClick('details')}
                />
                <Icon name="details" />
                <strong>Open details</strong>
                <small>View task details and read the chat in the board.</small>
              </label>
              <label className="card-click-choice">
                <input
                  id="card-click-codex"
                  type="radio"
                  name="cardClick"
                  value="codex"
                  checked={click === 'codex'}
                  disabled={saving}
                  onChange={() => setClick('codex')}
                />
                <Icon name="chatgpt" />
                <strong>Open in Codex</strong>
                <small>Go straight to the linked chat in the Codex app.</small>
              </label>
            </div>
            <p className="settings-fallback" id="card-click-fallback">
              <Icon name="info" />
              <span>Tasks without a linked Codex chat still open details.</span>
            </p>
          </fieldset>
          <label className="instance-toggle sound-setting">
            <input
              id="sound-enabled"
              type="checkbox"
              checked={sound}
              disabled={saving}
              onChange={(event) => setSound(event.target.checked)}
            />
            Play a sound when tasks move between lanes
          </label>
          {desktop && (
            <>
              <label className="instance-toggle sound-setting">
                <input
                  id="notifications-enabled"
                  type="checkbox"
                  checked={notifications === true}
                  disabled={
                    saving ||
                    notifications === null ||
                    capabilities?.notifications === false
                  }
                  onChange={(event) => setNotifications(event.target.checked)}
                />
                Show desktop notifications when tasks stop running
              </label>
              <p className="settings-help">
                {capabilities?.notifications === false
                  ? 'Desktop notifications are unavailable on this system.'
                  : 'Alerts hide task titles and messages. You may be asked for permission when you save.'}
              </p>
            </>
          )}
          <p className="settings-scope">
            Card click, sound, and appearance preferences are saved on this
            board.
          </p>
          <div className="settings-sections">
            <SettingsSection
              active={open}
              id="auto-resolve-section"
              title="Auto-resolve tasks"
              summary={auto.enabled ? 'On' : 'Off'}
              expanded={Boolean(sections['auto-resolve-section'])}
              onExpandedChange={(expanded) =>
                showSection('auto-resolve-section', expanded)
              }
            >
              <fieldset className="auto-resolve-settings">
                <legend className="visually-hidden">Auto-resolve tasks</legend>
                <label className="instance-toggle">
                  <input
                    id="auto-resolve-enabled"
                    type="checkbox"
                    checked={auto.enabled}
                    disabled={saving}
                    onChange={(event) =>
                      setAuto((previous) => ({
                        ...previous,
                        enabled: event.target.checked,
                      }))
                    }
                  />{' '}
                  Enable auto-resolve by default
                </label>
                <label className="instance-toggle">
                  <input
                    id="resolve-pulls"
                    type="checkbox"
                    aria-describedby="resolve-pulls-help"
                    checked={auto.resolvePulls}
                    disabled={saving}
                    onChange={(event) =>
                      setAuto((previous) => ({
                        ...previous,
                        resolvePulls: event.target.checked,
                      }))
                    }
                  />{' '}
                  Auto-resolve closed or merged PRs
                </label>
                <p id="resolve-pulls-help" className="settings-help">
                  When enabled, closing or merging a linked PR starts the
                  countdown, regardless of message count. Turn off to keep these
                  tasks open. Tasks already marked or auto-resolved stay
                  resolved.
                </p>
                <div className="auto-resolve-fields">
                  <label htmlFor="auto-resolve-delay">
                    Countdown (seconds)
                    <input
                      id="auto-resolve-delay"
                      type="number"
                      min="1"
                      max="3600"
                      step="1"
                      required
                      value={auto.delaySeconds}
                      disabled={saving}
                      aria-describedby="auto-resolve-help"
                      onChange={(event) =>
                        setAuto((previous) => ({
                          ...previous,
                          delaySeconds: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label htmlFor="short-task-seconds">
                    Short-task limit (seconds)
                    <input
                      id="short-task-seconds"
                      type="number"
                      min="1"
                      max="86400"
                      step="1"
                      required
                      value={auto.shortTaskSeconds}
                      disabled={saving}
                      aria-describedby="auto-resolve-help"
                      onChange={(event) =>
                        setAuto((previous) => ({
                          ...previous,
                          shortTaskSeconds: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <label htmlFor="max-user-messages">
                    Maximum user messages per session
                    <input
                      id="max-user-messages"
                      type="number"
                      min="0"
                      max="1000000"
                      step="1"
                      required
                      value={auto.maxUserMessages}
                      disabled={saving}
                      aria-describedby="auto-resolve-help"
                      onChange={(event) =>
                        setAuto((previous) => ({
                          ...previous,
                          maxUserMessages: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
                <p id="auto-resolve-help">
                  Quick answers move to Resolved after the countdown only when
                  the session has at most this many user messages (default 3).
                  Set 0 to keep all user conversations open. Delay changes apply
                  to new countdowns. Turning this off cancels countdowns for
                  tasks following Settings. Task overrides keep their own On or
                  Off choice.
                </p>
              </fieldset>
            </SettingsSection>
            <SettingsSection
              active={open}
              id="instances-section"
              title="Codex instances"
              summary={`${instances.filter((instance) => instance.enabled).length} syncing`}
              expanded={Boolean(sections['instances-section'])}
              onExpandedChange={(expanded) =>
                showSection('instances-section', expanded)
              }
            >
              <p className="settings-help">Choose which instances to sync.</p>
              {capabilities && (
                <>
                  <p className="settings-help">
                    {capabilities.terminal
                      ? 'Terminal opens in ' + capabilities.terminal + '. '
                      : 'No supported terminal found. '}
                    {!capabilities.desktop &&
                      'Account-specific Codex links are unavailable. You can still monitor local chats. '}
                    {!capabilities.socket &&
                      'App Server sockets are unavailable. '}
                    {capabilities.os === 'linux' || !capabilities.tray
                      ? 'Closing the window quits JAB.'
                      : 'Closing hides JAB. Use the tray menu to quit.'}
                    {capabilities.tray &&
                      capabilities.login &&
                      ' Open at Login is in the tray menu.'}
                  </p>
                  {capabilities.os === 'windows' &&
                    (capabilities.wsl ? (
                      <>
                        <button
                          type="button"
                          className="instance-action"
                          disabled={saving || listing}
                          onClick={async () => {
                            setListing(true);
                            setError('');
                            try {
                              setDistros(await invoke<string[]>('wsl_distros'));
                            } catch (e) {
                              setError(String(e));
                            } finally {
                              setListing(false);
                            }
                          }}
                        >
                          {listing ? 'Checking WSL…' : 'List WSL distributions'}
                        </button>
                        {!capabilities.wslTerminal && (
                          <p className="settings-help">
                            Install Windows Terminal to open WSL folders in a
                            terminal.
                          </p>
                        )}
                        {distros && (
                          <p className="settings-help">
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
                              instances.some((i) => i.distro === distro)
                            }
                            onClick={() => {
                              const key = 'added-' + ++nextInstance.current;
                              setInstances((previous) => [
                                ...previous,
                                {
                                  key,
                                  id: '',
                                  name: 'Codex',
                                  enabled: true,
                                  custom: true,
                                  distro,
                                },
                              ]);
                            }}
                          >
                            {instances.some((i) => i.distro === distro)
                              ? 'Added '
                              : 'Add '}
                            {distro}
                          </button>
                        ))}
                      </>
                    ) : (
                      <p className="settings-help">
                        WSL is unavailable. Native Windows profiles can still
                        sync.
                      </p>
                    ))}
                </>
              )}
              <div id="instances">
                {instances.map((instance) => (
                  <fieldset
                    className="instance-row"
                    data-id={instance.id || ''}
                    key={instance.key}
                  >
                    <legend>
                      {instance.distro
                        ? 'WSL · ' + instance.distro
                        : instance.custom
                          ? 'Additional instance'
                          : instance.name}
                    </legend>
                    {field(instance, 'name', 'Display name')}
                    <label className="instance-toggle">
                      <input
                        type="checkbox"
                        checked={instance.enabled}
                        disabled={saving}
                        onChange={(event) =>
                          changeInstance(
                            instance.key,
                            'enabled',
                            event.target.checked,
                          )
                        }
                      />{' '}
                      Sync
                    </label>
                    {instance.custom && (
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
                          capabilities?.desktop !== false &&
                          field(
                            instance,
                            'profile',
                            'Desktop profile folder (optional)',
                            '/path/to/desktop-profile',
                          )}
                        {!instance.distro &&
                          capabilities?.socket !== false &&
                          field(
                            instance,
                            'socket',
                            'App Server socket (optional)',
                            '/path/to/app-server.sock',
                          )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            setInstances((previous) =>
                              previous.filter(
                                (row) => row.key !== instance.key,
                              ),
                            )
                          }
                        >
                          Remove instance
                        </button>
                      </>
                    )}
                  </fieldset>
                ))}
              </div>
              <button
                id="add-instance"
                type="button"
                disabled={saving}
                onClick={() => {
                  const key = `added-${++nextInstance.current}`;
                  setInstances((previous) => [
                    ...previous,
                    { key, id: '', name: '', enabled: true, custom: true },
                  ]);
                  showSection('instances-section');
                  requestAnimationFrame(() =>
                    dialog.ref.current
                      ?.querySelector<HTMLInputElement>(
                        '.instance-row:last-child input',
                      )
                      ?.focus(),
                  );
                }}
              >
                Add instance
              </button>
            </SettingsSection>
            <SettingsSection
              active={open}
              id="appearance-section"
              title="Appearance"
              summary={
                appearance === 'system'
                  ? 'System'
                  : appearance === 'light'
                    ? 'Light'
                    : 'Dark'
              }
              expanded={Boolean(sections['appearance-section'])}
              onExpandedChange={(expanded) =>
                showSection('appearance-section', expanded)
              }
            >
              <label htmlFor="theme">Theme</label>
              <select
                id="theme"
                aria-label="Appearance"
                value={appearance}
                disabled={saving}
                onChange={(event) =>
                  setAppearance(event.target.value as ThemePreference)
                }
              >
                <option value="system">System theme</option>
                <option value="light">Light theme</option>
                <option value="dark">Dark theme</option>
              </select>
            </SettingsSection>
          </div>
          <p id="settings-error" role="alert" hidden={!error}>
            {error}
          </p>
        </div>
        <footer className="dialog-footer settings-footer">
          <Button
            id="cancel-settings"
            type="button"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            Save settings
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
