import type { ChatMessage, Instance, Task } from './types.ts';
export const harnessNames = {
  codex: 'Codex',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  jsonl: 'Custom JSONL',
  acp: 'ACP agent',
};
export type Harness = keyof typeof harnessNames;
export const isCodex = ({ harness }: { harness?: Harness }) =>
  (harness ?? 'codex') === 'codex';
export const environmentName = (id = 'local') =>
  id === 'local' ? 'This device' : id.replace(/^wsl:/, 'WSL · ');
export const environmentId = (profile: Instance) =>
  profile.environmentId || (profile.distro ? 'wsl:' + profile.distro : 'local');
export const exampleMapping = {
  version: 1,
  pattern: '*.jsonl',
  id: 'session',
  time: 'at',
  project: 'cwd',
  title: '',
  role: 'role',
  message: 'text',
  status: 'state',
  running: 'busy',
};
export interface CommandConfig {
  version: 1;
  executable: string;
  args: string[];
  readOnlyLoad: boolean;
}
export const capabilityLabels = {
  list: 'List conversations',
  history: 'Read messages',
  follow: 'Follow changes',
  live: 'Live status',
  open: 'Open conversation',
  send: 'Send prompts',
};
export const statusLabels = {
  unknown: 'Unknown',
  stale: 'Stale',
  running: 'Running',
  awaitingInput: 'Awaiting input',
  completed: 'Completed',
  failed: 'Failed',
};
export interface Diagnostics {
  health: {
    installation: 'installed' | 'missing' | 'unknown' | 'notRequired';
    authentication: 'signedIn' | 'signedOut' | 'unknown' | 'notRequired';
    history: 'available' | 'empty' | 'unavailable' | 'unsupported' | 'unknown';
    state: 'ready' | 'paused' | 'error' | 'checking' | 'limited';
    error?: string | null;
  };
  capabilities: Record<keyof typeof capabilityLabels, boolean>;
}
export interface Preview extends Diagnostics {
  proof?: string;
  sessions: {
    id: string;
    title: string;
    cwd?: string | null;
    updatedAt?: number | null;
    status: keyof typeof statusLabels;
    metadata?: { state?: string };
    messages: ChatMessage[];
  }[];
}
export function profileState(profile: Instance, issue?: string | null) {
  if (!profile.enabled) return 'Paused';
  if (issue || profile.health?.state === 'error') return 'Check source';
  if (profile.health?.state === 'limited') return 'Limited';
  if (profile.health?.state === 'checking') return 'Checking';
  return profile.id ? 'Syncing' : 'Pending';
}

// A retained card can outlive its profile. Pausing keeps the cached history,
// while removing the source revokes access even to an already open drawer.
export function transcriptAccess(
  task: Task | undefined,
  profiles: Instance[] | undefined,
) {
  if (!task || isCodex(task)) return {};
  const source = profiles?.find(
    (i) => i.id === task.instanceId && i.harness === task.harness,
  );
  if (!source)
    return {
      blocked: 'Profile removed. This transcript is no longer available.',
    };
  if (source.capabilities?.list && !source.capabilities.history)
    return { blocked: 'Titles only. This profile does not provide messages.' };
  if (!source.enabled)
    return { notice: 'Sync paused. Showing the last saved messages.' };
  if (task.sourceStatus === 'stale')
    return { notice: 'Source unavailable. Saved messages may be out of date.' };
  return {};
}
