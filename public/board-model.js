const acronyms = new Set(['jab', 'ai', 'api', 'ui', 'ux', 'dns', 'sql', 'css', 'html', 'http', 'https', 'url', 'pr', 'sdk', 'cli', 'ci', 'cd', 'id', 'ip']);

export function projectName(value = '') {
  return String(value).replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').split(/[\s_\p{Pd}]+/u).filter(Boolean)
    .map(word => acronyms.has(word.toLowerCase()) ? word.toUpperCase()
      : word[0].toLocaleUpperCase() + word.slice(1).toLocaleLowerCase()).join(' ');
}

export const isDone = task => Boolean(task.manualDone || task.autoResolve?.state === 'resolved' || (task.pullState === 'merged' && !task.columnId && task.resolvePulls !== false && !task.reopened && task.autoResolve?.state !== 'pending'));
export const taskAutoResolveDefault = (task, settings) => task.codexGenerated ? settings?.generatedEnabled !== false : Boolean(settings?.enabled);
export const taskAutoResolveEnabled = (task, settings) => typeof task.autoResolveOverride === 'boolean' ? task.autoResolveOverride : taskAutoResolveDefault(task, settings);
const environmentKey = (task, value) => task.environmentId && task.environmentId !== 'local'
  ? JSON.stringify([task.environmentId, value]) : value;
const isMonitor = task => task.harness && task.harness !== 'codex';
const fallbackProject = task => isMonitor(task) ? 'Unknown project' : 'Codex';
export const projectKey = task => environmentKey(task, task.repository || task.projectFolder || task.cwd || task.project || fallbackProject(task));
export const projectLabel = task => projectName(task.project || (task.projectFolder || task.cwd || '').split(/[\\/]/).filter(Boolean).at(-1) || fallbackProject(task));

export function projectTarget(entries) {
  return entries.map(({ task }) => task).filter(task => !isMonitor(task) && (task.projectOpenUrl || task.mainProjectFolder || task.projectFolder || task.cwd))
    .sort((a, b) => Number(Boolean(b.mainProjectFolder)) - Number(Boolean(a.mainProjectFolder))
      || Number(Boolean(b.projectOpenUrl)) - Number(Boolean(a.projectOpenUrl))
      || String(a.instanceId || '').localeCompare(String(b.instanceId || ''))
      || String(a.projectOpenUrl || a.projectFolder || a.cwd || '').localeCompare(String(b.projectOpenUrl || b.projectFolder || b.cwd || '')))[0];
}

export function projectLaunchTargets(entries, instance = '') {
  const profiles = new Map();
  for (const entry of entries) {
    const id = entry.task.instanceId;
    if (instance && id !== instance) continue;
    if (!profiles.has(id)) profiles.set(id, []);
    profiles.get(id).push(entry);
  }
  return [...profiles.values()].map(projectTarget).filter(task => task?.projectOpenUrl)
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId));
}

export function taskStatus(task) {
  const merged = task.pullState === 'merged';
  const mergedStatus = { kind: 'complete', label: 'PR merged', icon: 'merge' };
  if (task.autoResolve?.state === 'resolved') return merged ? mergedStatus : { kind: 'complete', label: 'Auto-resolved', icon: 'check' };
  if (task.manualDone) return merged ? mergedStatus : { kind: 'complete', label: 'Marked resolved', icon: 'check' };
  if (merged && !task.reopened && task.resolvePulls !== false) return mergedStatus;
  if (isMonitor(task)) {
    switch (task.sourceStatus) {
      case 'running': return { kind: 'progress', label: 'Running', icon: 'clock' };
      case 'awaitingInput': return { kind: 'warning', label: 'Awaiting input', icon: 'clock', attention: true };
      case 'failed': return { kind: 'warning', label: 'Failed', icon: 'attention', attention: true };
      case 'completed': return { kind: 'complete', label: 'Completed', icon: 'check' };
      case 'stale': return { kind: 'unknown', label: 'Stale', icon: 'clock' };
      default: return { kind: 'unknown', label: 'Unknown', icon: 'clock' };
    }
  }
  if (/in progress|Codex running/.test(task.codexStatus || '')) return { kind: 'progress', label: 'Codex running', icon: 'clock' };
  if (/Waiting for (approval|input)/.test(task.codexStatus || '')) return { kind: 'warning', label: task.codexStatus, icon: 'clock', attention: true };
  const warning = task.githubError ? 'GitHub check failed'
    : task.pullState === 'closed' ? 'PR closed without merging'
    : /failed|interrupted|error/.test(task.codexStatus || '') && task.codexStatus;
  if (warning) return { kind: 'warning', label: warning, icon: 'attention', attention: true };
  if (task.pullState === 'open') return { kind: 'open', label: 'PR open', icon: 'pr' };
  if (merged) return mergedStatus;
  if (task.codexStatus === 'Last turn completed') return { kind: 'complete', label: 'Turn completed', icon: 'check' };
  return { kind: 'unknown', label: task.codexStatus || 'Activity unavailable', icon: 'clock' };
}

export function runningStartedAt(task) {
  return taskStatus(task).kind === 'progress' && Number.isFinite(task.turn?.startedAt)
    && task.turn.startedAt > 0 && !Number.isFinite(task.turn.completedAt) ? task.turn.startedAt : null;
}

export function runningProgress(startedAt, now = Date.now()) {
  const elapsed = Math.max(0, now - startedAt);
  const pass = 30 * 60 * 1000;
  return {
    phase: Math.min(2, Math.floor(elapsed / pass)),
    percent: elapsed >= 3 * pass ? 100 : elapsed % pass / pass * 100,
  };
}

export function formatRunningTime(startedAt, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function activityChangedAt(task) {
  const status = taskStatus(task);
  const changedAt = task.statusChangedAt * 1000;
  const updatedAt = task.updatedAt * 1000;
  const completedAt = task.turn?.completedAt;
  const candidates = status.kind !== 'complete' ? [changedAt, updatedAt]
    : status.icon === 'merge' ? [Date.parse(task.mergedAt), changedAt, completedAt, updatedAt]
    : task.autoResolve?.state === 'resolved' ? [changedAt, task.autoResolve.deadline, completedAt, updatedAt]
    : task.manualDone ? [changedAt, completedAt, updatedAt]
    : [completedAt, changedAt, updatedAt];
  return candidates.find(time => Number.isFinite(time) && time > 0) ?? null;
}

export function formatTimeAgo(changedAt, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - changedAt) / 1000));
  if (seconds < 60) return 'Now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

// Compare feed snapshots, not rendered/filter results, so routine redraws stay quiet.
export function taskHighlight(previous, current) {
  if (!previous) return null;
  if (current.status.attention) {
    return !previous.status.attention || previous.status.label !== current.status.label ? 'attention' : null;
  }
  if (isMonitor(current.task)) {
    return current.task.sourceStatus === 'completed' && previous.task.sourceStatus !== 'completed' ? 'complete' : null;
  }
  if (current.kind === 'chat' && current.task.codexStatus === 'Last turn completed' &&
      (previous.task.codexStatus !== 'Last turn completed' ||
       (current.task.turn?.id && previous.task.turn?.id && current.task.turn.id !== previous.task.turn.id))) {
    return 'complete';
  }
  return null;
}

// Group only loaded chats. Roots with missing parents or cycles stay available to the orphan filter.
function groupAttachedThreads(entries) {
  const byId = new Map(entries.map(entry => [entry.task.id, entry]));
  return entries.filter(entry => {
    if (!entry.task.attachedParentId) return true;
    let root = entry;
    const seen = new Set();
    while (root.task.attachedParentId) {
      if (seen.has(root)) return true;
      seen.add(root);
      const parent = byId.get(root.task.attachedParentId);
      if (!parent || parent.task.instanceId !== entry.task.instanceId) break;
      root = parent;
    }
    if (root === entry) return true;
    (root.children ??= []).push(entry);
    return false;
  });
}

export function boardEntries(board) {
  const custom = new Set((board.columns || []).filter(column => column.color).map(column => column.id));
  const laneFor = task => {
    if (isDone(task)) return 'resolved';
    if (custom.has(task.columnId)) return task.columnId;
    return task.later ? 'later' : 'open';
  };
  const tagNames = new Map((board.tags || []).map(tag => [tag.id, tag.name]));
  const repositories = new Map((board.tasks || []).filter(task => task.repository && task.projectFolder)
    .map(task => [environmentKey(task, task.projectFolder), task]));
  // New chats can sync before their Git metadata. Group them with existing chats in the same folder.
  const withProject = task => {
    const project = repositories.get(environmentKey(task, task.projectFolder || task.cwd));
    return { ...task, repository: task.repository || project?.repository,
      repositoryUrl: task.repositoryUrl || (!task.repository || task.repository === project?.repository ? project?.repositoryUrl : undefined) };
  };
  return groupAttachedThreads((board.tasks || []).map(task => ({ task: withProject(task), tagNames: task.tagIds?.map(id => tagNames.get(id)), kind: 'chat', lane: laneFor(task), status: taskStatus(task) })));
}

export const taskStatusFilters = [
  { id: 'attention', label: 'Needs attention', icon: 'attention' },
  { id: 'completed', label: 'Turn completed', icon: 'check' },
  { id: 'running', label: 'Running', icon: 'clock' },
  { id: 'pr', label: 'PR open', icon: 'pr' },
  { id: 'merged', label: 'PR merged', icon: 'merge' },
  { id: 'resolved', label: 'Resolved', icon: 'check-all' },
  { id: 'other', label: 'Other activity', icon: 'clock' },
];

// Merged PRs have their own activity filter in every lane.
export function entryStatusKey(entry) {
  if (entry.status.icon === 'merge') return 'merged';
  if (entry.lane === 'resolved') return 'resolved';
  if (entry.status.attention) return 'attention';
  if (entry.status.kind === 'progress') return 'running';
  if (entry.status.kind === 'open') return 'pr';
  if (entry.status.kind === 'complete') return 'completed';
  return 'other';
}

function hasTag(task, id) {
  return id === 'none' ? !task.tagIds?.length : Boolean(task.tagIds?.includes(id));
}

export function filterEntries(entries, { project = '', instance = '', environment = '', harness = '', origin = '', today = true, showOrphans = false, search = '', attention = false, statuses = null, tagIds = [], match = 'any', pinned = null, sort = 'status' } = {}, now = new Date()) {
  const day = date => new Date(date).toDateString();
  const sortTime = task => (sort === 'created' ? null : task.statusChangedAt) ?? task.createdAt ?? task.updatedAt ?? 0;
  const query = search.trim().toLocaleLowerCase();
  return entries.filter(entry => {
    const { task, status } = entry;
    const activity = task.updatedAt ?? task.createdAt ?? (isMonitor(task) ? task.resolvedAt : undefined);
    // Attached entries left at the top level have no usable parent.
    return (showOrphans || !task.attachedParentId)
      && (!project || projectKey(task) === project)
      && (!instance || task.instanceId === instance)
      && (!environment || (task.environmentId || 'local') === environment)
      && (!harness || (task.harness || 'codex') === harness)
      && (!origin || Boolean(task.codexGenerated) === (origin === 'generated'))
      && (!attention || status.attention)
      && (statuses === null || statuses.includes(entryStatusKey(entry)))
      && (!today || entry.lane !== 'resolved' || (Number.isFinite(activity)
        && day(activity * 1000) === day(now))
        || (Number.isFinite(task.todoLinkedAt) && day(task.todoLinkedAt * 1000) === day(now))
        || entry.children?.some(child => day(child.task.updatedAt * 1000) === day(now)))
      && (task.id === pinned || !tagIds.length || (match === 'all'
        ? tagIds.every(id => hasTag(task, id))
        : tagIds.some(id => hasTag(task, id))))
      && (task.id === pinned || !query || [task.title, task.note, task.branch, task.project, projectLabel(task), task.projectFolder, task.cwd, status.label,
        ...(entry.children || []).map(child => child.task.title), ...(entry.tagNames || [])]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(query));
  })
    .sort((a, b) => sortTime(b.task) - sortTime(a.task)
        || (b.task.createdAt ?? 0) - (a.task.createdAt ?? 0));
}

export function groupProjects(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = projectKey(entry.task);
    if (!groups.has(key)) groups.set(key, { key, name: projectLabel(entry.task), entries: [] });
    groups.get(key).entries.push(entry);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.key.localeCompare(b.key));
}

export function groupOpenStatuses(entries) {
  const groups = [
    { key: 'attention', name: 'Needs attention', entries: [] },
    { key: 'complete', name: 'Completed', entries: [] },
    { key: 'running', name: 'Running', entries: [] },
    { key: 'other', name: 'Other activity', entries: [] },
  ];
  for (const entry of entries) {
    const index = entry.status.attention ? 0
      : entry.status.kind === 'complete' || (!isMonitor(entry.task) && entry.task.codexStatus === 'Last turn completed') ? 1
      : entry.status.kind === 'progress' ? 2 : 3;
    groups[index].entries.push(entry);
  }
  return groups.filter(group => group.entries.length);
}
