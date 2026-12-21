import { useEffect, useRef, useState } from 'react';
import { Icon } from './icon.tsx';

// JAB routes profile-specific launches through jab://<profile>/threads/<id>.
// Only the thread portion belongs in the native link.
export function codexLink(openUrl?: string | null) {
  const thread =
    /^(?:codex:\/\/|jab:\/\/[\w.-]+\/)threads\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(
      openUrl || '',
    );
  return thread ? 'codex://threads/' + thread[1] : null;
}

export function CopyCodexLink({
  link,
  disabled,
}: {
  link: string;
  disabled: boolean;
}) {
  const [state, setState] = useState<'idle' | 'copying' | 'copied' | 'manual'>(
    'idle',
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const copied = state === 'copied';

  useEffect(
    () => () => {
      attempt.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );

  function dismiss() {
    setState('idle');
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (state !== 'manual') return;
    field.current?.focus({ preventScroll: true });
    field.current?.select();
    const dialog = field.current?.closest('dialog');
    const escape = (event: Event) => {
      if (event.target !== dialog) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    };
    dialog?.addEventListener('cancel', escape, true);
    return () => dialog?.removeEventListener('cancel', escape, true);
  }, [state]);

  async function copy() {
    if (state === 'copying' || disabled) return;
    const id = ++attempt.current;
    window.clearTimeout(timer.current);
    setState('copying');
    try {
      await navigator.clipboard.writeText(link);
      if (attempt.current !== id) return;
      setState('copied');
      timer.current = window.setTimeout(() => setState('idle'), 2200);
    } catch {
      if (attempt.current === id) setState('manual');
    }
  }

  return (
    <>
      <button
        ref={trigger}
        id="copy-codex-link"
        className="copy-link"
        type="button"
        data-state={state}
        onClick={copy}
        disabled={disabled}
        aria-label="Copy Codex link"
        aria-busy={state === 'copying'}
      >
        <span aria-hidden="true">
          <Icon name="link" />
          Copy Codex link
        </span>
        {copied && (
          <span aria-hidden="true">
            <Icon name="check" />
            Link copied
          </span>
        )}
      </button>
      <span className="sr-only" role="status">
        {copied && 'Codex link copied'}
      </span>
      {state === 'manual' && (
        <div className="manual-link">
          <label htmlFor="codex-url" id="manual-help">
            Copy the selected link manually.
          </label>
          <button type="button" className="link-control" onClick={dismiss}>
            Done
          </button>
          <textarea
            id="codex-url"
            ref={field}
            readOnly
            rows={2}
            value={link}
            aria-label="Codex deep link"
            aria-describedby="manual-help"
            onClick={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </>
  );
}
