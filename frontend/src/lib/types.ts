import type {
  CommandConfig,
  Diagnostics,
  Harness,
  exampleMapping,
  statusLabels,
} from './agents.ts';
export type Lane = string;
export interface BoardColumn {
  id: string;
  name: string;
  color?: string;
}
export type ThemePreference = 'system' | 'light' | 'dark';
export type RuntimeIndicatorPreference = 'bar' | 'edge' | 'aurora' | 'off';
export type CardClickPreference = 'codex' | 'details';

export interface Instance extends Partial<Diagnostics> {
  harness?: Harness;
  environmentId?: string;
  config?: typeof exampleMapping | CommandConfig;
  grant?: string;
  proof?: string;
  distro?: string | null;
  id: string;
  name: string;
  enabled: boolean;
  home?: string;
  todoEligible?: boolean;
  profile?: string;
  socket?: string;
  custom: boolean;
}

export interface Pull {
  url: string;
  number: number;
  repository: string;
}

export interface TaskTurn {
  id: string;
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs?: number | null;
}

export interface AutoResolveState {
  state: 'pending' | 'resolved' | 'cancelled' | 'skipped';
  turnId: string;
  sourceTurnId?: string | null;
  reason?: 'merge' | 'close';
  deadline?: number;
  delayMs?: number;
}

export interface TaskTag {
  taskCount?: number;
  overlaps?: Record<string, number>;
  id: string;
  name: string;
  color: string;
}
export type TagChange =
  | {
      action: 'save';
      id?: string;
      name: string;
      color: string;
      add: string[];
      remove: string[];
    }
  | { action: 'merge'; id: string; target: string }
  | { action: 'create'; taskId: string; name: string; color: string }
  | ({ action: 'update' } & TaskTag)
  | { action: 'delete'; id: string }
  | { action: 'assign'; taskId: string; id: string; assigned: boolean };

export interface Task {
  harness?: Harness;
  transcriptRevision?: number;
  sourceStatus?: keyof typeof statusLabels;
  attentionReason?: string | null;
  nativeId?: string;
  sourceMetadata?: Record<string, unknown>;
  environmentId?: string;
  tagIds?: string[];
  attachedParentId?: string | null;
  /** A verified create_thread relationship, separate from attached chats. */
  createdByTaskId?: string | null;
  id: string;
  instanceId: string;
  title: string;
  titlePending?: boolean;
  customTitle?: string;
  note?: string;
  createdAt?: number;
  updatedAt?: number;
  todoLinkedAt?: number;
  statusChangedAt?: number;
  resolvedAt?: number | null;
  project?: string;
  cwd?: string | null;
  projectFolder?: string | null;
  mainProjectFolder?: string | null;
  projectOpenUrl?: string | null;
  repository?: string | null;
  repositoryUrl?: string | null;
  branch?: string | null;
  chatLink?: string;
  openUrl?: string | null;
  threadId?: string;
  codexStatus?: string;
  manualDone?: boolean;
  later?: boolean;
  columnId?: string | null;
  reopened?: boolean;
  pull?: Pull | null;
  pullState?: 'open' | 'closed' | 'merged' | null;
  pullTitle?: string;
  pullSuggestions?: Pull[];
  mergedAt?: string | null;
  githubError?: string | null;
  match?: string | null;
  resolvePulls?: boolean;
  autoResolve?: AutoResolveState | null;
  codexGenerated?: boolean;
  autoResolveOverride?: boolean | null;
  autoResolveEnabled?: boolean;
  turn?: TaskTurn | null;
  userMessageCount?: number | null;
}

export interface TaskStatus {
  kind: 'complete' | 'progress' | 'warning' | 'open' | 'unknown';
  label: string;
  icon: string;
  attention?: boolean;
}

export interface TaskEntry {
  children?: TaskEntry[];
  kind: 'chat';
  task: Task;
  lane: Lane;
  status: TaskStatus;
}

export interface PendingTaskAction {
  lane: Lane;
  startedAt: number;
}

export interface AutoResolveSettings {
  showGenerated?: boolean;
  generatedEnabled?: boolean;
  generatedDelaySeconds?: number;
  keepRunningOpen?: boolean;
  keepFailedOpen?: boolean;
  keepWaitingOpen?: boolean;
  enabled: boolean;
  resolvePulls: boolean;
  delaySeconds: number;
  shortTaskSeconds: number;
  maxUserMessages: number;
}

export interface ColumnLayout {
  collapsedColumns: string[];
  revision: number;
  widthMode?: 'full' | 'limited';
}

export interface Todo {
  model?: string;
  reasoning?: string;
  preview?: string | null;
  savedAt?: number | null;
  environmentId?: string;
  browsed?: boolean;
  id: string;
  title: string;
  cwd: string;
  instanceId: string;
  note: string;
  status: 'draft' | 'sending' | 'created' | 'queued' | 'uncertain' | 'review';
  error?: string | null;
  openUrl?: string | null;
}

export interface BoardSnapshot {
  drafts?: Todo[];
  briefing?: BriefingSettings;
  mcp?: McpSettings & { command: string };
  revision?: number;
  serverNow: number;
  historySince: number;
  historyStatus?: 'loading' | 'failed' | null;
  hasMore: boolean;
  loadedDays: number;
  lastSync: string | null;
  refreshing: boolean;
  githubRefreshing: boolean;
  sources: Record<string, string | null>;
  columnLayout: ColumnLayout | null;
  columns?: BoardColumn[];
  instances: Instance[];
  autoResolve: AutoResolveSettings;
  tasks: Task[];
  tags?: TaskTag[];
  pollSeconds: number;
}

export interface ChatMessage {
  role: string;
  text: string;
}

export interface ChatData {
  harness?: Harness;
  title: string;
  project?: string;
  instance?: string;
  openUrl?: string | null;
  messages: ChatMessage[];
  nextCursor?: string | null;
}

export interface Project {
  cwd: string;
  name: string;
  openUrl?: string | null;
}

export interface SyncStatus {
  text: string;
  busy: boolean;
}

export interface BriefingSettings {
  context?: boolean;
  instanceId: string;
  notes: boolean;
  chats: boolean;
  other: boolean;
  model?: string;
  reasoning?: string;
  style?: 'concise' | 'detailed';
  group?: boolean;
  quiet?: boolean;
}
export type BriefingCard = Record<
  'done' | 'doing' | 'next',
  { text: string; refs: string[] }
>;
export interface BriefingGroup {
  card?: BriefingCard;
  name: string;
  summary: string;
  sources: { id: string; label: string }[];
}
export interface BriefingItem {
  running?: boolean;
  pending?: boolean;
  sourceId?: string;
  changed?: boolean;
  updatedAt?: number;
  id: string;
  project: string;
  title: string;
  state: string;
  detail: string;
  evidence: string;
  at: number | null;
}
export interface BriefingStep extends BriefingItem {
  requestNew?: boolean;
  requestAt?: number;
  level: 'Confirmed' | 'Likely' | 'Suggested';
}
export interface DailyBriefing {
  narrative?: boolean;
  from?: number;
  to?: number;
  range?: string;
  earlier?: boolean;
  baseline?: boolean;
  model?: string;
  requestedModel?: string;
  reasoning?: string;
  group?: boolean;
  groups?: BriefingGroup[];
  date: string;
  generatedAt: number;
  instance: string;
  heading: string;
  lead: string;
  warning: string;
  done: BriefingItem[];
  open: BriefingItem[];
  next: BriefingStep[];
}
export interface BriefingHistory {
  baseline?: number | null;
  today: string;
  reports: DailyBriefing[];
}

export interface McpSettings {
  enabled: boolean;
  instanceIds: string[];
  projects: string[];
  notes: boolean;
  excerpts: boolean;
  chats: boolean;
  briefings: boolean;
}
