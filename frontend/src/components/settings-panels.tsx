import {
  Bell,
  Layers,
  MessageSquare,
  StickyNote,
  LockKeyhole,
  MousePointer2,
  Volume2,
} from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { desktop } from '../lib/desktop.ts';
import type {
  AutoResolveSettings,
  BriefingSettings,
  Instance,
  CardClickPreference,
  ThemePreference,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { ThemeOptions } from './theme-options.tsx';

function SettingSwitch({
  id,
  icon,
  title,
  help,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  help: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="row">
      {icon}
      <span className="copy">
        <strong id={id + '-title'}>{title}</strong>
        <span id={id + '-help'} className="help">
          {help}
        </span>
      </span>
      <input
        type="checkbox"
        className="switch"
        role="switch"
        id={id}
        aria-labelledby={id + '-title'}
        aria-describedby={id + '-help'}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export function GeneralPanel({
  appearance,
  setAppearance,
  click,
  setClick,
  sound,
  setSound,
  notifications,
  setNotifications,
  available,
  initialNotifications,
  saving,
}: {
  appearance: ThemePreference;
  setAppearance: (v: ThemePreference) => void;
  click: CardClickPreference;
  setClick: (v: CardClickPreference) => void;
  sound: boolean;
  setSound: (v: boolean) => void;
  notifications: boolean | null;
  setNotifications: (v: boolean) => void;
  available: boolean;
  initialNotifications: boolean | null;
  saving: boolean;
}) {
  return (
    <>
      <ThemeOptions
        value={appearance}
        onChange={setAppearance}
        disabled={saving}
      />
      <div className="row opening">
        <MousePointer2 className="icon" aria-hidden="true" />
        <div className="copy">
          <strong id="open-label">Card and list clicks</strong>
          <span className="help" id="open-help">
            Tasks without a linked chat open in Details.
          </span>
        </div>
        <div
          className="segments"
          role="radiogroup"
          aria-labelledby="open-label"
          aria-describedby="open-help"
        >
          {(['details', 'codex'] as const).map((value) => (
            <label key={value}>
              <input
                className="hidden-radio"
                name="cardClick"
                type="radio"
                value={value}
                id={'card-click-' + value}
                checked={click === value}
                disabled={saving}
                onChange={() => setClick(value)}
              />
              <Icon name={value === 'details' ? 'details' : 'chatgpt'} />
              {value === 'details' ? 'Open details' : 'Open in Codex'}
            </label>
          ))}
        </div>
      </div>
      <SettingSwitch
        id="sound-enabled"
        icon={<Volume2 className="icon" aria-hidden="true" />}
        title="Lane sounds"
        help="Play a sound when a task moves between lanes."
        checked={sound}
        disabled={saving}
        onChange={setSound}
      />
      {desktop && (
        <SettingSwitch
          id="notifications-enabled"
          icon={<Bell className="icon" aria-hidden="true" />}
          title="Desktop notifications"
          help={
            !available ? (
              'Desktop notifications are unavailable on this system.'
            ) : (
              <>
                Notify me when a task stops running. Alerts hide titles and
                messages.
                {notifications && !initialNotifications && (
                  <span id="privacy" className="flex">
                    <LockKeyhole className="icon" aria-hidden="true" />
                    You may be asked for permission when you save.
                  </span>
                )}
              </>
            )
          }
          checked={notifications === true}
          disabled={saving || notifications === null || !available}
          onChange={setNotifications}
        />
      )}
    </>
  );
}

const limits = [
  {
    key: 'delaySeconds',
    id: 'auto-resolve-delay',
    title: 'Countdown',
    min: 1,
    max: 3600,
  },
  {
    key: 'shortTaskSeconds',
    id: 'short-task-seconds',
    title: 'Short-task limit',
    min: 1,
    max: 86400,
  },
  {
    key: 'maxUserMessages',
    id: 'max-user-messages',
    title: 'Max user messages',
    min: 0,
    max: 1000000,
  },
] as const;
type Limit = (typeof limits)[number]['key'];
export type AutoResolveDraft = Omit<AutoResolveSettings, Limit> &
  Record<Limit, number | string>;
const defaultLimits = {
  delaySeconds: 30,
  shortTaskSeconds: 120,
  maxUserMessages: 3,
};
export const defaults: AutoResolveSettings = {
  enabled: false,
  resolvePulls: true,
  ...defaultLimits,
};

function RulePreview({
  auto,
  initial,
}: {
  auto: AutoResolveDraft;
  initial: AutoResolveSettings;
}) {
  const valid = limits.every(({ key, min, max }) => {
    const value = Number(auto[key]);
    return (
      auto[key] !== '' &&
      Number.isInteger(value) &&
      value >= min &&
      value <= max
    );
  });
  const delay = Number(auto.delaySeconds);
  const seconds = Number(auto.shortTaskSeconds);
  const messages = Number(auto.maxUserMessages);
  const wait = (
    <>
      {' '}
      after a <strong>{delay.toLocaleString()}-second countdown</strong>.
    </>
  );
  const notes = [];
  if (initial.enabled && !auto.enabled)
    notes.push(
      'Saving cancels countdowns for tasks that follow the board default. Individual overrides stay in effect.',
    );
  if (initial.resolvePulls && !auto.resolvePulls)
    notes.push(
      'Saving cancels pending PR countdowns. Resolved tasks stay resolved.',
    );
  if (valid && messages < initial.maxUserMessages)
    notes.push(
      'Saving cancels quick-answer countdowns above this message limit.',
    );
  if (valid && delay !== initial.delaySeconds)
    notes.push('The new delay applies to future countdowns.');
  return (
    <>
      <div className="summary" aria-live="polite">
        <strong className="flex" id="summary-title">
          <Icon name="info" />
          {auto.enabled
            ? 'How tasks move to Resolved'
            : 'For tasks with auto-resolve turned on'}
        </strong>
        <p id="summary-text">
          {!valid ? (
            'Enter valid limits to preview the rule.'
          ) : messages === 0 ? (
            <>
              Sessions with user messages stay open.
              {auto.resolvePulls && (
                <>
                  {' '}
                  Closing or merging a linked PR still resolves the task{wait}
                </>
              )}
            </>
          ) : (
            <>
              If an answer takes less than{' '}
              <strong>
                {seconds.toLocaleString()}{' '}
                {seconds === 1 ? 'second' : 'seconds'}
              </strong>{' '}
              and the session has at most{' '}
              <strong>
                {messages.toLocaleString()}{' '}
                {messages === 1 ? 'user message' : 'user messages'}
              </strong>
              , the task moves to Resolved{wait}
            </>
          )}
        </p>
      </div>
      <p className="form-note" id="consequences">
        {notes.join(' ') ||
          'Set the message limit to 0 to keep user conversations open. You can cancel a countdown on the task card.'}
      </p>
    </>
  );
}

export function AutoPanel({
  auto,
  setAuto,
  initial,
  saving,
}: {
  auto: AutoResolveDraft;
  setAuto: (v: AutoResolveDraft) => void;
  initial: AutoResolveSettings;
  saving: boolean;
}) {
  const countdown = useRef<HTMLInputElement>(null);
  return (
    <>
      <SettingSwitch
        id="auto-resolve-enabled"
        icon={<Icon name="clock-check" />}
        title="Auto-resolve tasks by default"
        help={
          auto.enabled
            ? 'Use the clock icon to keep individual tasks open.'
            : 'Only tasks you enable with the clock icon can auto-resolve.'
        }
        checked={auto.enabled}
        disabled={saving}
        onChange={(enabled) => setAuto({ ...auto, enabled })}
      />
      <SettingSwitch
        id="resolve-pulls"
        icon={<Icon name="merge" />}
        title="Auto-resolve closed or merged PRs"
        help={
          auto.resolvePulls
            ? 'Skip the time and message limits when a linked PR closes or merges.'
            : 'Tasks with closed or merged PRs stay open, even after a quick answer.'
        }
        checked={auto.resolvePulls}
        disabled={saving}
        onChange={(resolvePulls) => setAuto({ ...auto, resolvePulls })}
      />
      <div className="rule-header">
        <h3>Countdown and limits</h3>
        {limits.some(({ key }) => Number(auto[key]) !== defaultLimits[key]) && (
          <button
            type="button"
            className="text-btn"
            id="restore"
            disabled={saving}
            onClick={() => {
              setAuto({ ...auto, ...defaultLimits });
              countdown.current?.focus();
            }}
          >
            Restore defaults
          </button>
        )}
      </div>
      <div className="rules">
        {limits.map(({ key, id, min, max, title }) => (
          <label key={key} className="field">
            {title}
            <span className="input">
              <input
                id={id}
                ref={key === 'delaySeconds' ? countdown : undefined}
                type="number"
                step={1}
                min={min}
                max={max}
                required
                disabled={saving}
                value={auto[key]}
                onChange={(event) =>
                  setAuto({ ...auto, [key]: event.target.value })
                }
                aria-label={
                  key === 'maxUserMessages'
                    ? 'Maximum user messages per session'
                    : title + ' in seconds'
                }
              />
              <span className="unit">
                {key === 'maxUserMessages' ? 'per session' : 'sec'}
              </span>
            </span>
          </label>
        ))}
      </div>
      <RulePreview auto={auto} initial={initial} />
    </>
  );
}

export const briefingOff: BriefingSettings = {
  instanceId: '',
  notes: false,
  chats: false,
  other: false,
};

export function BriefingPanel({
  generators,
  value,
  onChange,
  saving,
}: {
  generators: Instance[];
  value: BriefingSettings;
  onChange: (value: BriefingSettings) => void;
  saving: boolean;
}) {
  const selected = generators.find(
    (instance) => instance.id === value.instanceId,
  );
  return (
    <>
      <h3 id="briefing-generator">Generate with</h3>
      <p className="help" id="briefing-help">
        {generators.length
          ? 'Choose a saved local Codex instance to write your briefing.'
          : 'Enable and save a local Codex instance to generate briefings.'}
      </p>
      <div
        className="segments"
        role="radiogroup"
        aria-labelledby="briefing-generator"
        aria-describedby="briefing-help"
      >
        {[{ id: '', name: 'Off' }, ...generators].map(({ id, name }) => (
          <label key={id}>
            <input
              type="radio"
              className="hidden-radio"
              name="briefingInstance"
              value={id}
              checked={value.instanceId === id}
              disabled={saving}
              onChange={() => onChange({ ...briefingOff, instanceId: id })}
            />
            {id && <Icon name="chatgpt" />}
            <span>{name}</span>
          </label>
        ))}
      </div>
      <h3>Board context</h3>
      <SettingSwitch
        id="briefing-notes"
        title="Task notes"
        icon={<StickyNote className="icon" aria-hidden="true" />}
        help="Include notes saved on the board."
        disabled={saving || !selected}
        checked={value.notes}
        onChange={(notes) => onChange({ ...value, notes })}
      />
      <SettingSwitch
        id="briefing-chats"
        title="Recent chat excerpts"
        icon={<MessageSquare className="icon" aria-hidden="true" />}
        help="Include recent Codex messages to help explain decisions and blockers."
        disabled={saving || !selected}
        checked={value.chats}
        onChange={(chats) => onChange({ ...value, chats })}
      />
      <SettingSwitch
        id="briefing-other"
        title="Include other instances"
        icon={<Layers className="icon" aria-hidden="true" />}
        help="Include all currently syncing instances. Changes require a new selection."
        disabled={saving || !selected}
        checked={value.other}
        onChange={(other) => onChange({ ...value, other })}
      />
      <p
        role="status"
        className={'briefing-scope' + (value.other ? ' sharing' : '')}
      >
        <LockKeyhole className="icon" aria-hidden="true" />
        <span>
          {selected ? (
            <>
              When you generate a briefing, JAB sends task details and selected
              context from{' '}
              {value.other ? 'all enabled instances' : 'this instance only'} to{' '}
              <strong>{selected.name}</strong> for processing.
            </>
          ) : (
            'Briefings are off. Choose an instance to enable on-demand generation.'
          )}
        </span>
      </p>
    </>
  );
}
