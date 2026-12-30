import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useLayoutEffect, useRef, useState } from 'react';

interface Preferences {
  check: boolean;
  install: boolean;
}

interface UpdateStatus extends Preferences {
  version: string;
  configured: boolean;
  phase:
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'installing'
    | 'ready'
    | 'current'
    | 'error';
  updateVersion: string | null;
  lastChecked: number | null;
  progress: number | null;
  error: string | null;
}

type Command = 'check_for_updates' | 'install_update' | 'restart_after_update';

function changes(status: Preferences, draft: Preferences) {
  return (
    Number(status.check !== draft.check) +
    Number(status.install !== draft.install)
  );
}

export function useUpdates(open: boolean) {
  const [status, setStatus] = useState<UpdateStatus>();
  const [draft, setDraft] = useState<Preferences>();
  const [command, setCommand] = useState<Command>();
  const [failure, setFailure] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [attempt, retry] = useState(0);
  const session = useRef<(() => Promise<void>) | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setStatus(undefined);
      setDraft(undefined);
      setCommand(undefined);
      setFailure('');
      setLoadError(false);
      return;
    }
    // A tray click or a background check can invalidate an in-flight reply.
    // Keep unsaved edits separate from the most recent native snapshot.
    let sequence = 0;
    async function refresh() {
      if (session.current !== refresh) return;
      const request = ++sequence;
      try {
        const next = await invoke<UpdateStatus>('update_status');
        if (request !== sequence || session.current !== refresh) return;
        setStatus(next);
        setDraft((current) =>
          current && changes(next, current) ? current : undefined,
        );
        setLoadError(false);
      } catch {
        if (request === sequence && session.current === refresh)
          setLoadError(true);
      }
    }
    session.current = refresh;
    const subscription = listen('updates-changed', () => {
      // A newer operation (possibly from the tray) supersedes a transient
      // command error. Persistent failures arrive in the status itself.
      if (session.current === refresh) setFailure('');
      return refresh();
    });
    void subscription.then(refresh, () => {
      if (session.current === refresh) setLoadError(true);
    });
    return () => {
      session.current = null;
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, [open, attempt]);

  async function run(action: Command) {
    const refresh = session.current;
    if (!refresh || command || !status) return;
    setCommand(action);
    setFailure('');
    try {
      if (action === 'install_update')
        await invoke(action, { version: status.updateVersion });
      else await invoke(action);
    } catch (error) {
      if (session.current === refresh) setFailure(String(error));
    } finally {
      // Also read after the command so its result is visible before a retry.
      await refresh();
      if (session.current === refresh) setCommand(undefined);
    }
  }

  async function save() {
    if (!draft || !status?.configured) return;
    try {
      await invoke('save_update_preferences', {
        check: draft.check,
        install: draft.install,
      });
    } catch (error) {
      throw new Error(String(error));
    }
  }

  return {
    status,
    version: status?.version ?? null,
    pending: status?.phase === 'available' || status?.phase === 'ready',
    busy:
      command === 'install_update' ||
      command === 'restart_after_update' ||
      status?.phase === 'downloading' ||
      status?.phase === 'installing',
    changed: status && draft ? changes(status, draft) : 0,
    preferences: draft ?? status,
    edit(next: Preferences) {
      setDraft(status && changes(status, next) ? next : undefined);
    },
    save,
    command,
    run,
    failure,
    loadError,
    reload: () => retry((n) => n + 1),
  };
}
