import { useState } from 'react';
import {
  CircleAlert,
  CircleCheck,
  CloudDownload,
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
  RefreshCw,
  RotateCw,
} from 'lucide-react';
import { SettingSwitch } from './settings-panels.tsx';
import { Button } from './ui/button.tsx';
import { useUpdates } from './use-updates.ts';
import { UpdateFlight } from './update-flight.tsx';
import './updates-panel.css';

export { useUpdates };

type Updates = ReturnType<typeof useUpdates>;
type Status = NonNullable<Updates['status']>;

function banner(status: Status, later: boolean, windows: boolean) {
  const { phase, version, updateVersion, lastChecked, progress } = status;
  const last =
    lastChecked &&
    new Date(lastChecked).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  if (!status.configured) {
    return {
      title: 'JAB ' + version,
      text: 'This build uses manual updates. Download the latest release from GitHub.',
      action: 'View releases',
      Icon: ExternalLink,
    };
  }
  switch (phase) {
    case 'checking':
      return {
        title: 'Checking for updates…',
        text: 'Looking for a newer version of JAB.',
        action: 'Checking…',
        Icon: LoaderCircle,
      };
    case 'available':
      return {
        title: 'Update available',
        text:
          'JAB ' +
          updateVersion +
          ' is ready to download.' +
          (windows ? ' Installation closes and restarts JAB.' : ''),
        action: 'Download and install',
        Icon: Download,
      };
    case 'downloading':
    case 'installing':
      return {
        title:
          phase === 'downloading'
            ? 'Downloading update…'
            : 'Installing update…',
        text:
          'JAB ' +
          updateVersion +
          (phase === 'downloading' && progress !== null
            ? ' · ' + progress + '% complete'
            : ''),
      };
    case 'ready':
      return {
        title: later ? 'Restart pending' : 'Ready to restart',
        text: later
          ? 'JAB ' +
            updateVersion +
            ' will be active the next time you open JAB.'
          : 'Restart JAB to finish updating to ' + updateVersion + '.',
        action: 'Restart JAB',
        Icon: RotateCw,
      };
    case 'error':
      return {
        title: 'Update failed',
        text: 'Check for updates to try again.',
        action: 'Try again',
        Icon: RefreshCw,
      };
    default:
      return {
        title: phase === 'current' ? 'JAB is up to date' : 'JAB ' + version,
        text:
          (phase === 'current' ? 'Version ' + version + ' · ' : '') +
          (last ? 'Last checked ' + last : 'No recent update check.'),
        action: 'Check for updates',
        Icon: RefreshCw,
      };
  }
}

interface UpdatesPanelProps {
  updates: Updates;
  saving: boolean;
  dirty: boolean;
  windows?: boolean;
}

export function UpdatesPanel({
  updates,
  saving,
  dirty,
  windows = false,
}: UpdatesPanelProps) {
  const [later, setLater] = useState(false);
  const {
    status,
    preferences,
    edit,
    command,
    run,
    failure,
    loadError,
    reload,
  } = updates;
  if (loadError) {
    return (
      <div className="update-load-error">
        <span role="alert">Could not load update settings.</span>
        <Button type="button" disabled={saving || !!command} onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  if (!status || !preferences)
    return <p role="status">Loading update settings…</p>;
  const { phase, progress, configured, updateVersion } = status;
  const version = updateVersion ?? status.version;
  const { title, text, action, Icon } = banner(status, later, windows);
  const blocked = dirty && updates.pending;
  const error = status.error || failure;
  return (
    <>
      <div
        className="update-banner"
        aria-busy={updates.busy || phase === 'checking'}
      >
        <UpdateFlight />
        <div className="update-content">
          <div role="status" aria-atomic="true">
            <h3>
              {phase === 'current' && <CircleCheck className="icon good" />}
              {phase === 'error' && <CircleAlert className="icon offline" />}
              {title}
            </h3>
            <p>{text}</p>
          </div>
          <div className="update-actions">
            {action && Icon ? (
              <Button
                type="button"
                variant="primary"
                disabled={
                  !!command || saving || blocked || phase === 'checking'
                }
                onClick={() =>
                  void run(
                    phase === 'available'
                      ? 'install_update'
                      : phase === 'ready'
                        ? 'restart_after_update'
                        : 'check_for_updates',
                  )
                }
              >
                <Icon className={phase === 'checking' ? 'icon spin' : 'icon'} />
                {action}
              </Button>
            ) : (
              <progress
                aria-label={title}
                value={
                  phase === 'downloading' ? (progress ?? undefined) : undefined
                }
                max={100}
              />
            )}
            {phase === 'ready' && !later && (
              <button
                className="defer"
                type="button"
                disabled={saving || !!command}
                onClick={() => setLater(true)}
              >
                Later
              </button>
            )}
          </div>
        </div>
      </div>
      {error && (
        <p className="update-error" role="alert">
          {error}
        </p>
      )}
      {blocked && (
        <p className="help" role="status">
          Save or cancel your settings changes before{' '}
          {phase === 'ready' ? 'restarting' : 'installing'}.
        </p>
      )}
      <a
        className="release-notes"
        href={
          'https://github.com/mkay1375/jab/releases/tag/v' +
          encodeURIComponent(version)
        }
        target="_blank"
        rel="noreferrer"
      >
        <FileText className="icon" />
        <strong>Release notes</strong>
        <span>v{version}</span>
        <ExternalLink className="icon" />
      </a>
      {configured && (
        <div className="auto-options">
          <h3>Automatic updates</h3>
          <SettingSwitch
            id="auto-check"
            title="Automatically check for updates"
            icon={<RefreshCw className="icon" />}
            help="Check 30 seconds after launch and every 24 hours while JAB runs."
            checked={preferences.check}
            onChange={(check) => edit({ check, install: false })}
            disabled={saving || updates.busy}
          />
          <SettingSwitch
            id="auto-install"
            title="Automatically download and install"
            icon={<CloudDownload className="icon" />}
            help={
              !preferences.check
                ? 'Turn on automatic checks to enable background installation.'
                : windows
                  ? 'Install verified updates without asking first. JAB will close and restart.'
                  : 'Install verified updates in the background without asking first.'
            }
            checked={preferences.install}
            onChange={(install) => edit({ check: true, install })}
            disabled={saving || !preferences.check || updates.busy}
          />
        </div>
      )}
    </>
  );
}
