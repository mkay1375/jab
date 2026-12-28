import {
  Folder,
  Bell,
  CircleAlert,
  Sparkles,
  MessageSquareText,
  Layers,
  MessageSquare,
  StickyNote,
  LockKeyhole,
  MousePointer2,
  MousePointerClick,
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
  RuntimeIndicatorPreference,
} from '../lib/types.ts';
import { Icon } from './icon.tsx';
import { BriefingModel } from './briefing-model.tsx';
import { ThemeOptions } from './theme-options.tsx';
import { RuntimeOptions } from './runtime-options.tsx';

export function SettingSwitch({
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
  indicator,
  setIndicator,
  click,
  setClick,
  hover,
  setHover,
  sound,
  setSound,
  showGenerated,
  setShowGenerated,
  notifications,
  setNotifications,
  available,
  initialNotifications,
  saving,
}: {
  appearance: ThemePreference;
  setAppearance: (v: ThemePreference) => void;
  indicator: RuntimeIndicatorPreference;
  setIndicator: (v: RuntimeIndicatorPreference) => void;
  click: CardClickPreference;
  setClick: (v: CardClickPreference) => void;
  hover: boolean;
  setHover: (v: boolean) => void;
  sound: boolean;
  setSound: (v: boolean) => void;
  showGenerated: boolean;
  setShowGenerated: (value: boolean) => void;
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
      <RuntimeOptions
        value={indicator}
        onChange={setIndicator}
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
        id="hover-actions"
        icon={<MousePointerClick className="icon" aria-hidden="true" />}
        title="Show card actions on hover"
        help="Fade in buttons when you hover or tab into a card. The drag handle stays visible."
        checked={hover}
        disabled={saving}
        onChange={setHover}
      />
      <SettingSwitch
        id="show-generated"
        icon={<Sparkles className="icon" aria-hidden="true" />}
        title="Show Codex-generated chats"
        help="Include automated chats on the board and in List view."
        checked={showGenerated}
        disabled={saving}
        onChange={setShowGenerated}
      />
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
const generatedLimit = {
  key: 'generatedDelaySeconds',
  id: 'generated-delay',
  title: 'Countdown',
  min: 1,
  max: 3600,
} as const;
type Limit = (typeof limits)[number]['key'] | typeof generatedLimit.key;
export type AutoResolveDraft = Omit<Required<AutoResolveSettings>, Limit> &
  Record<Limit, number | string>;
const defaultLimits = {
  delaySeconds: 30,
  shortTaskSeconds: 120,
  maxUserMessages: 3,
};
export const defaults: Required<AutoResolveSettings> = {
  showGenerated: false,
  generatedEnabled: true,
  generatedDelaySeconds: 30,
  keepRunningOpen: false,
  keepWaitingOpen: true,
  keepFailedOpen: true,
  enabled: false,
  resolvePulls: true,
  ...defaultLimits,
};

function Outcome({
  icon,
  title,
  description,
  seconds,
  continuing,
  hidden,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  seconds?: number;
  continuing?: boolean;
  hidden?: boolean;
}) {
  return (
    <div className="rule-outcome">
      <span className="flex">
        {icon}
        <span>
          {title}
          {description && <small>{description}</small>}
        </span>
      </span>
      {hidden ? (
        <span>Hidden</span>
      ) : seconds ? (
        <strong className="flex">
          <Icon name="clock-check" />
          {continuing ? 'Timer continues' : 'Resolves in ' + seconds + 's'}
        </strong>
      ) : (
        <span>Stays open</span>
      )}
    </div>
  );
}

function RulePreview({
  auto,
  initial,
  onVisibility,
  saving,
}: Pick<AutoPanelProps, 'auto' | 'initial' | 'onVisibility' | 'saving'>) {
  const valid = [...limits, generatedLimit].every(({ key, min, max }) => {
    const value = Number(auto[key]);
    return (
      auto[key] !== '' &&
      Number.isInteger(value) &&
      value >= min &&
      value <= max
    );
  });
  const generated = auto.generatedEnabled
    ? Number(auto.generatedDelaySeconds)
    : undefined;
  const notes = [];
  if (auto.showGenerated && auto.generatedEnabled && !auto.keepWaitingOpen)
    notes.push(
      'Automated chats awaiting input or approval can move to Resolved.',
    );
  if (initial.enabled && !auto.enabled)
    notes.push(
      'Saving cancels countdowns for your chats that follow the default.',
    );
  if (initial.generatedEnabled && !auto.generatedEnabled)
    notes.push(
      'Saving cancels countdowns for automated chats that follow the default.',
    );
  if (initial.resolvePulls && !auto.resolvePulls)
    notes.push(
      'Saving cancels pending PR countdowns. Resolved tasks stay resolved.',
    );
  if (valid && Number(auto.maxUserMessages) < initial.maxUserMessages)
    notes.push(
      'Saving cancels quick-answer countdowns above this message limit.',
    );
  if (
    valid &&
    (Number(auto.delaySeconds) !== initial.delaySeconds ||
      Number(auto.generatedDelaySeconds) !== initial.generatedDelaySeconds)
  )
    notes.push('New delays apply to future countdowns.');
  return (
    <>
      <div className="summary" aria-live="polite">
        <strong className="flex">
          <Icon name="info" />
          Rule preview
        </strong>
        {!valid ? (
          <p>Enter valid limits to preview the rules.</p>
        ) : (
          <>
            <Outcome
              icon={<MessageSquareText className="icon" aria-hidden="true" />}
              title="Your chat"
              description={
                auto.enabled && Number(auto.maxUserMessages) > 0
                  ? 'within limits'
                  : undefined
              }
              seconds={
                auto.enabled && Number(auto.maxUserMessages) > 0
                  ? Number(auto.delaySeconds)
                  : undefined
              }
            />
            <Outcome
              icon={<Sparkles className="icon" aria-hidden="true" />}
              title="Automated chat"
              description="running"
              seconds={auto.keepRunningOpen ? undefined : generated}
              hidden={!auto.showGenerated}
            />
            <Outcome
              icon={<Icon name="check" />}
              title="Automated chat"
              description="completed"
              continuing={!auto.keepRunningOpen}
              seconds={generated}
              hidden={!auto.showGenerated}
            />
            <Outcome
              icon={<CircleAlert className="icon" aria-hidden="true" />}
              title="Automated chat"
              description={
                auto.keepFailedOpen === auto.keepWaitingOpen
                  ? 'failed or waiting'
                  : 'failed'
              }
              seconds={auto.keepFailedOpen ? undefined : generated}
              hidden={!auto.showGenerated}
            />
            {auto.keepFailedOpen !== auto.keepWaitingOpen && (
              <Outcome
                icon={<Icon name="clock" />}
                title="Automated chat"
                description="waiting"
                seconds={auto.keepWaitingOpen ? undefined : generated}
                hidden={!auto.showGenerated}
              />
            )}
          </>
        )}
      </div>
      <p className="form-note" id="consequences">
        {!auto.showGenerated && (
          <>
            Automated chats are hidden.{' '}
            <button
              type="button"
              className="text-btn"
              disabled={saving}
              onClick={onVisibility}
            >
              Change visibility in General
            </button>{' '}
          </>
        )}
        {notes.join(' ') ||
          (auto.showGenerated
            ? auto.generatedEnabled
              ? 'Checked states stop the countdown and bring auto-resolved chats back to Open.'
              : 'Automated chats stay open while auto-resolve is off.'
            : '')}
      </p>
    </>
  );
}

type AutoPanelProps = {
  auto: AutoResolveDraft;
  setAuto: (v: AutoResolveDraft) => void;
  initial: Required<AutoResolveSettings>;
  saving: boolean;
  onVisibility: () => void;
};

export function AutoPanel({
  auto,
  setAuto,
  initial,
  saving,
  onVisibility,
}: AutoPanelProps) {
  const countdown = useRef<HTMLInputElement>(null);
  const numberField = ({
    key,
    id,
    title,
    min,
    max,
  }: (typeof limits)[number] | typeof generatedLimit) => (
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
          onChange={(event) => setAuto({ ...auto, [key]: event.target.value })}
          aria-label={
            key === 'generatedDelaySeconds'
              ? 'Codex-generated chat countdown in seconds'
              : key === 'maxUserMessages'
                ? 'Maximum user messages per session'
                : title + ' in seconds'
          }
        />
        <span className="unit">
          {key === 'maxUserMessages' ? 'per session' : 'sec'}
        </span>
      </span>
    </label>
  );
  return (
    <>
      <SettingSwitch
        id="auto-resolve-enabled"
        icon={<MessageSquareText className="icon" aria-hidden="true" />}
        title="Auto-resolve your chats"
        help={
          auto.enabled
            ? 'Apply your limits to chats you start or take over.'
            : 'Chats you start or take over stay open.'
        }
        checked={auto.enabled}
        disabled={saving}
        onChange={(enabled) => setAuto({ ...auto, enabled })}
      />
      <details id="your-rules">
        <summary>
          <Icon name="chevron" className="arrow" />
          Countdown, limits and PRs
        </summary>
        <div className="rules">{limits.map(numberField)}</div>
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

        <p className="form-note" id="personal-hint">
          {auto.maxUserMessages === '' ||
          auto.shortTaskSeconds === '' ||
          auto.delaySeconds === '' ? (
            'Enter valid limits to preview the rule.'
          ) : Number(auto.maxUserMessages) === 0 ? (
            'Chats with user messages stay open unless a PR rule applies.'
          ) : (
            <>
              When enabled, answers under {auto.shortTaskSeconds}s in chats with
              up to {auto.maxUserMessages} user{' '}
              {Number(auto.maxUserMessages) === 1 ? 'message' : 'messages'}{' '}
              resolve after a {auto.delaySeconds}s countdown.
            </>
          )}
        </p>
      </details>
      <SettingSwitch
        id="generated-enabled"
        icon={<Sparkles className="icon" aria-hidden="true" />}
        title="Auto-resolve Codex-generated chats"
        help={
          auto.generatedEnabled
            ? auto.keepRunningOpen
              ? 'The countdown starts when the run finishes.'
              : 'The countdown starts when the run begins.'
            : 'Automated chats stay open by default.'
        }
        checked={auto.generatedEnabled}
        disabled={saving}
        onChange={(generatedEnabled) => setAuto({ ...auto, generatedEnabled })}
      />
      <div className="automated-options">
        {numberField(generatedLimit)}
        <fieldset disabled={saving}>
          <legend>Keep open</legend>
          <div className="flex">
            <label>
              <input
                id="keep-running-open"
                type="checkbox"
                checked={auto.keepRunningOpen}
                aria-describedby="generated-enabled-help"
                onChange={(e) =>
                  setAuto({ ...auto, keepRunningOpen: e.target.checked })
                }
              />
              Running
            </label>
            <label>
              <input
                id="keep-failed-open"
                type="checkbox"
                checked={auto.keepFailedOpen}
                onChange={(e) =>
                  setAuto({ ...auto, keepFailedOpen: e.target.checked })
                }
              />
              Failed runs
            </label>
            <label>
              <input
                id="keep-waiting-open"
                type="checkbox"
                checked={auto.keepWaitingOpen}
                onChange={(e) =>
                  setAuto({ ...auto, keepWaitingOpen: e.target.checked })
                }
              />
              Waiting for input
            </label>
          </div>
        </fieldset>
      </div>
      <RulePreview {...{ auto, initial, onVisibility, saving }} />
    </>
  );
}

export const briefingOff: Required<BriefingSettings> = {
  context: false,
  instanceId: '',
  notes: false,
  chats: false,
  other: false,
  model: '',
  reasoning: 'medium',
  style: 'concise',
  group: true,
  quiet: false,
};

export function BriefingPanel({
  sameSources,
  active,
  generators,
  value,
  onChange,
  saving,
}: {
  active: boolean;
  sameSources: boolean;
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
          ? 'Choose a local Codex instance. Separate calls write each project in Persian, check the reports and prioritize them.'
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
      {selected && (
        <>
          <BriefingModel
            key={selected.id}
            value={value}
            onChange={onChange}
            saving={saving}
            active={active}
          />
          <SettingSwitch
            id="briefing-group"
            title="Group related projects"
            icon={<Sparkles className="icon" aria-hidden="true" />}
            help="Let Codex recognize related work across projects and repositories."
            disabled={saving}
            checked={value.group ?? true}
            onChange={(group) => onChange({ ...value, group })}
          />
          <SettingSwitch
            id="briefing-quiet"
            title="Show unchanged projects"
            icon={<Folder className="icon" aria-hidden="true" />}
            help="Expand the list of projects without new activity."
            disabled={saving}
            checked={value.quiet ?? false}
            onChange={(quiet) => onChange({ ...value, quiet })}
          />
        </>
      )}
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
        help="Include recent messages from open chats."
        disabled={saving || !selected}
        checked={value.chats}
        onChange={(chats) => onChange({ ...value, chats })}
      />
      <SettingSwitch
        id="briefing-context"
        title="Project context"
        icon={<MessageSquareText className="icon" aria-hidden="true" />}
        help="Include excerpts of the first and latest requests and recent replies from open and resolved chats, even when recent chat excerpts are off."
        disabled={saving || !selected}
        checked={value.context ?? false}
        onChange={(context) => onChange({ ...value, context })}
      />
      <SettingSwitch
        id="briefing-other"
        title="Include other instances"
        icon={<Layers className="icon" aria-hidden="true" />}
        help={
          sameSources
            ? 'Include all currently syncing instances. Changes require a new selection.'
            : 'Save instance changes first, then select sharing again.'
        }
        disabled={saving || !selected || !sameSources}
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
