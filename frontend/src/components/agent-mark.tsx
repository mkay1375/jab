import type { ReactNode } from 'react';
import { FileJson2, SquareTerminal } from 'lucide-react';
import { Icon } from './icon.tsx';
import { isCodex, type Harness } from '../lib/agents.ts';
import './agents.css';

const marks = {
  codex: <Icon name="chatgpt" />,
  claude: (
    <svg viewBox="0 0 32 32" fill="currentColor">
      <path d="M14 2l3-.7 1 11 6-10 2.5 2-6 10 10-5 .9 3.4-11 3.6 10.1 2.8-1 3.2-10.2-3.6 7.4 8-3.1 2.2-6-9.2.7 11-3.6.1.3-10.7-5.2 9.3-3-1.6 6.4-9.1-10 5.3L1.6 21l10.3-4.1L.6 16l.4-3.6 11.6 2.3-9.4-7.1 2.4-2.5 8.3 8-4.3-11 3.1-.9 3.2 11Z" />
    </svg>
  ),
  opencode: (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path fillRule="evenodd" d="M2 2h20v20H2zm5 5v10h10V7Z" />
      <path opacity=".5" d="M7 10h10v7H7z" />
    </svg>
  ),
  cursor: (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 .7 22 6.5 12 12 2 6.5Z" opacity=".55" />
      <path d="M2 6.5 12 12v11.2L2 17.5z" opacity=".8" />
      <path d="M22 6.5v11L12 23.2V12z" />
      <path fill="var(--surface)" d="M5 8h13l-6 10.6V12Z" />
    </svg>
  ),
  jsonl: <FileJson2 />,
  acp: <SquareTerminal />,
};
export function AgentMark({ harness = 'codex' }: { harness?: Harness }) {
  return (
    <span className={'agent-mark ' + harness} aria-hidden="true">
      {marks[harness]}
    </span>
  );
}

export function AgentLabel({
  harness,
  children,
}: {
  harness?: Harness;
  children: ReactNode;
}) {
  if (isCodex({ harness })) return children;
  return (
    <span className="agent-label">
      {children}
      <span className="agent-experimental">Experimental</span>
    </span>
  );
}
