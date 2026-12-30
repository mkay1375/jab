import { ChevronDown, ChevronRight, MessageSquare } from 'lucide-react';
import {
  capabilityLabels,
  statusLabels,
  type Diagnostics,
  type Preview,
} from '../lib/agents.ts';

const conditions = {
  installed: 'Installed',
  missing: 'Missing',
  unknown: 'Unknown',
  notRequired: 'Not required',
  signedIn: 'Signed in',
  signedOut: 'Signed out',
  available: 'Readable',
  empty: 'Empty',
  unavailable: 'Unavailable',
  unsupported: 'Unsupported',
};
export function Health({ health, capabilities }: Partial<Diagnostics>) {
  if (!health) return null;
  return (
    <>
      <div className="health">
        <div>
          <span>Installation</span>
          <strong>{conditions[health.installation]}</strong>
        </div>
        <div>
          <span>Authentication</span>
          <strong>{conditions[health.authentication]}</strong>
        </div>
        <div>
          <span>History</span>
          <strong>
            {capabilities?.list && !capabilities.history
              ? 'Titles only'
              : conditions[health.history]}
          </strong>
        </div>
      </div>
      {health.error && <p className="notice warning">{health.error}</p>}
    </>
  );
}
export function Capabilities({ capabilities }: Partial<Diagnostics>) {
  if (!capabilities) return null;
  return (
    <details className="caps">
      <summary>
        <ChevronRight className="icon" />
        Profile capabilities
      </summary>
      <div className="cap-grid">
        {Object.entries(capabilityLabels).map(([key, label]) => {
          const enabled = capabilities[key as keyof typeof capabilities];
          return (
            <div key={key}>
              {label}
              <span className={enabled ? 'yes' : ''}>
                {enabled ? 'Yes' : 'No'}
              </span>
            </div>
          );
        })}
      </div>
    </details>
  );
}
export function AgentPreview({
  preview,
  mapped = false,
  summaryOnly = false,
}: {
  preview: Preview;
  mapped?: boolean;
  summaryOnly?: boolean;
}) {
  const { sessions, capabilities } = preview;
  return (
    <>
      {mapped && preview.proof && preview.health.state !== 'error' && (
        <p className="result-line">Valid mapping · Schema v1</p>
      )}
      <Health {...preview} />
      {!capabilities.list ? (
        <p className="notice warning">This source cannot list conversations.</p>
      ) : (
        !capabilities.history && (
          <p className="notice">
            Only conversation titles and metadata are available. Messages cannot
            be read.
          </p>
        )
      )}
      <div className="split preview-head">
        <h3>Conversation preview</h3>
        <span className="help">{sessions.length} shown</span>
      </div>
      <div className="conversation-list">
        {sessions.map((session, index) => {
          const { id, title, status, messages, metadata, updatedAt } = session;
          return (
            <details key={id} open={mapped && index === 0}>
              <summary>
                <MessageSquare className="icon" />
                <span dir="auto">{title || id}</span>
                <span className="state" data-state={status}>
                  {statusLabels[status]}
                </span>
                <ChevronDown className="icon" />
              </summary>
              <dl>
                <dt>Session ID</dt>
                <dd>{id}</dd>
                {updatedAt != null &&
                  Number.isFinite(new Date(updatedAt).getTime()) && (
                    <>
                      <dt>Timestamp</dt>
                      <dd>{new Date(updatedAt).toISOString()}</dd>
                    </>
                  )}
                <dt>Project</dt>
                <dd>{session.cwd || 'Unknown'}</dd>
                {typeof metadata?.state === 'string' && (
                  <>
                    <dt>Status</dt>
                    <dd>
                      {metadata.state} → {statusLabels[status]}
                    </dd>
                  </>
                )}
              </dl>
              <div className="transcript">
                {messages.length
                  ? messages.map(({ role, text }, i) => (
                      <p key={i} dir="auto">
                        <b>{role}</b>
                        {text}
                      </p>
                    ))
                  : summaryOnly
                    ? 'Summary only. Open the saved task to read available messages.'
                    : 'No messages available.'}
              </div>
            </details>
          );
        })}
      </div>
      <Capabilities {...preview} />
      {mapped && (
        <p className="notice">
          JAB groups messages by session ID within this profile. Unrecognized
          states appear as Unknown.
        </p>
      )}
    </>
  );
}
