import assert from 'node:assert/strict';
import test from 'node:test';
import { taskAutoResolveEnabled, projectName, projectKey, projectLabel, projectTarget, projectLaunchTargets, boardEntries, filterEntries, groupProjects, groupOpenStatuses, taskStatus, entryStatusKey, taskStatusFilters, runningStartedAt, runningProgress, formatRunningTime, activityChangedAt, formatTimeAgo } from '../public/board-model.js';

test('finished turn age uses its completion time rather than later metadata updates', () => {
  const task = { codexStatus: 'Last turn completed', turn: { completedAt: 100000 }, statusChangedAt: 150, updatedAt: 200 };
  assert.equal(activityChangedAt(task), 100000);
  assert.equal(activityChangedAt({ ...task, updatedAt: 500 }), 100000);
  assert.equal(activityChangedAt({ ...task, turn: null }), 150000);
  assert.equal(activityChangedAt({ codexStatus: 'Last turn completed', updatedAt: 200 }), 200000);
});

test('resolution ages use the event represented by the displayed status', () => {
  const task = { codexStatus: 'Last turn completed', turn: { completedAt: 100000 }, statusChangedAt: 150, updatedAt: 200 };
  assert.equal(activityChangedAt({ ...task, manualDone: true }), 150000);
  assert.equal(activityChangedAt({ ...task, autoResolve: { state: 'resolved', deadline: 120000 } }), 150000);
  assert.equal(activityChangedAt({ autoResolve: { state: 'resolved', deadline: 120000 } }), 120000);
  assert.equal(activityChangedAt({ manualDone: true, turn: { completedAt: 100000 }, autoResolve: { state: 'resolved', deadline: 120000 } }), 120000);
  assert.equal(activityChangedAt({ ...task, pullState: 'merged', mergedAt: '2026-01-01T12:00:00Z' }), Date.parse('2026-01-01T12:00:00Z'));
  assert.equal(activityChangedAt({ ...task, pullState: 'merged', mergedAt: 'invalid' }), 150000);
  assert.equal(activityChangedAt({ ...task, pullState: 'merged', resolvePulls: false, mergedAt: '2026-01-01T12:00:00Z' }), Date.parse('2026-01-01T12:00:00Z'));
  assert.equal(activityChangedAt({ ...task, pullState: 'merged', reopened: true, mergedAt: '2026-01-01T12:00:00Z' }), Date.parse('2026-01-01T12:00:00Z'));
});

test('other statuses use their change time without reusing an old completion or creation date', () => {
  for (const codexStatus of ['Codex running', 'Waiting for input', 'Waiting for approval', 'Turn interrupted', 'Activity unavailable']) {
    assert.equal(activityChangedAt({ codexStatus, turn: { completedAt: 100000 }, statusChangedAt: 150, updatedAt: 200 }), 150000);
    assert.equal(activityChangedAt({ codexStatus, updatedAt: 200 }), 200000);
  }
  assert.equal(activityChangedAt({ codexStatus: 'Last turn completed', pullState: 'open', turn: { completedAt: 100000 }, statusChangedAt: 160 }), 160000);
  assert.equal(activityChangedAt({ codexStatus: 'Last turn completed', createdAt: 100, updatedAt: NaN }), null);
});

test('status ages show Now below a minute, then minutes, hours, and days, and clamp clock skew', () => {
  assert.equal(formatTimeAgo(1000, 1000), 'Now');
  assert.equal(formatTimeAgo(1000, 60999), 'Now');
  assert.equal(formatTimeAgo(1000, 61000), '1m ago');
  assert.equal(formatTimeAgo(1000, 3601000), '1h ago');
  assert.equal(formatTimeAgo(1000, 172801000), '2d ago');
  assert.equal(formatTimeAgo(1000, 0), 'Now');
});

test('running time uses the current turn only and formats elapsed seconds, minutes, and hours', () => {
  const task = { codexStatus: 'Codex running', turn: { id: 'current', startedAt: 1000 } };
  assert.equal(runningStartedAt(task), 1000);
  assert.equal(runningStartedAt({ ...task, codexStatus: 'Last recorded turn is in progress' }), 1000);
  for (const change of [
    { turn: null }, { turn: { startedAt: NaN } }, { turn: { startedAt: '1000' } },
    { turn: { startedAt: 1000, completedAt: 2000 } }, { manualDone: true },
    { codexStatus: 'Waiting for input' }, { codexStatus: 'Waiting for approval' },
    { codexStatus: 'Last turn completed' }, { codexStatus: 'Last turn interrupted' },
  ]) assert.equal(runningStartedAt({ ...task, ...change }), null);
  assert.equal(formatRunningTime(1000, 1000), '0s');
  assert.equal(formatRunningTime(1000, 60999), '59s');
  assert.equal(formatRunningTime(1000, 61000), '1m 0s');
  assert.equal(formatRunningTime(1000, 126000), '2m 5s');
  assert.equal(formatRunningTime(1000, 3601000), '1h 0m');
  assert.equal(formatRunningTime(1000, 90061000), '25h 1m');
  assert.equal(formatRunningTime(1000, 0), '0s');
});

test('runtime bars refill every thirty minutes and hold the final color after ninety', () => {
  const startedAt = 100000;
  for (const [seconds, phase, percent] of [
    [0, 0, 0], [900, 0, 50], [1800, 1, 0], [2700, 1, 50],
    [3600, 2, 0], [4500, 2, 50], [5400, 2, 100], [7200, 2, 100],
    [172800, 2, 100],
  ]) assert.deepEqual(runningProgress(startedAt, startedAt + seconds * 1000), { phase, percent });
  for (const [minutes, phase] of [[30, 0], [60, 1], [90, 2]]) {
    const state = runningProgress(startedAt, startedAt + minutes * 60000 - 1);
    assert.equal(state.phase, phase);
    assert.ok(state.percent > 99.99 && state.percent < 100);
  }
});

test('runtime bars use the supplied clock and reset for a new turn', () => {
  const now = 10000000;
  assert.deepEqual(runningProgress(now + 1000, now), { phase: 0, percent: 0 });
  assert.deepEqual(runningProgress(now - 45 * 60000, now), { phase: 1, percent: 50 });
  assert.deepEqual(runningProgress(now, now), { phase: 0, percent: 0 });
});

test('selects one canonical main-folder link regardless of chat order or instance', () => {
  const legacy = { instanceId: 'a', projectOpenUrl: 'codex://new?path=worktree' };
  const main = { instanceId: 'demo', mainProjectFolder: '/workspace/demo-project',
    projectOpenUrl: 'codex://new?path=%2Fworkspace%2Fdemo-project' };
  const other = { ...main, instanceId: 'other' };
  const entries = [legacy, other, main].map(task => ({ task }));
  assert.equal(projectTarget(entries), main);
  assert.equal(projectTarget(entries.toReversed()), main);
  assert.equal(projectTarget([{ task: main }]), main);
  assert.equal(projectTarget([{ task: {} }]), undefined);
  const unavailable = { ...main, projectOpenUrl: null };
  assert.equal(projectTarget([{ task: unavailable }]), unavailable);
});

test('project display names use spaces and familiar acronyms without changing identity', () => {
  assert.equal(projectName('jab'), 'JAB');
  assert.equal(projectName('market-pilot'), 'Market Pilot');
  assert.equal(projectName('api_client-ui'), 'API Client UI');
  assert.equal(projectName('myProject'), 'My Project');
  assert.equal(projectName('JAB'), 'JAB');
  const task = { project: 'jab', projectFolder: '/Projects/jab', repository: 'owner/jab' };
  assert.equal(projectLabel(task), 'JAB');
  assert.equal(projectKey(task), 'owner/jab');
  assert.equal(task.projectFolder, '/Projects/jab');
});

test('multiple PRs leave the task status and attention unchanged', () => {
  for (const match of ['Multiple attached PRs', 'Multiple PRs created in chat', 'Multiple PRs match this branch']) {
    for (const codexStatus of ['Last turn completed', 'Last turn failed', 'Waiting for input']) {
      assert.deepEqual(taskStatus({ match, codexStatus }), taskStatus({ codexStatus }));
    }
  }
});

test('waiting and failed tasks stay visible for attention even when a PR is open', () => {
  assert.equal(taskStatus({ codexStatus: 'Waiting for approval', pullState: 'open' }).attention, true);
  assert.equal(taskStatus({ codexStatus: 'Last turn failed', pullState: 'open' }).attention, true);
  assert.equal(taskStatus({ pullState: 'merged', codexStatus: 'Waiting for approval' }).attention, undefined);
  assert.equal(taskStatus({ pullState: 'closed' }).label, 'PR closed without merging');
});

test('new chats share the existing project while Git metadata is still syncing', () => {
  const board = { tasks: [
    { id: 'existing', projectFolder: '/a/jab', repository: 'owner/jab', repositoryUrl: 'https://github.example.com/owner/jab' },
    { id: 'new', projectFolder: '/a/jab', repository: null },
  ] };
  assert.equal(groupProjects(boardEntries(board)).length, 1);
  assert.equal(groupProjects(boardEntries(board))[0].key, 'owner/jab');
  assert.equal(board.tasks[1].repository, null);
  assert.ok(boardEntries(board).every(({ task }) => task.repositoryUrl === 'https://github.example.com/owner/jab'));
  assert.equal(board.tasks[1].repositoryUrl, undefined);
});

test('open status groups prioritize attention, completed turns, and running within each project', () => {
  const entries = boardEntries({ tasks: [
    { id: 'running', project: 'alpha', codexStatus: 'Codex running' },
    { id: 'completed-pr', project: 'alpha', codexStatus: 'Last turn completed', pullState: 'open' },
    { id: 'merged', project: 'alpha', pullState: 'merged', reopened: true },
    { id: 'unknown', project: 'alpha' },
    { id: 'waiting', project: 'alpha', codexStatus: 'Waiting for input' },
    { id: 'completed', project: 'alpha', codexStatus: 'Last turn completed' },
    { id: 'failed-check', project: 'alpha', codexStatus: 'Last turn completed', githubError: 'Unavailable' },
    { id: 'other-project', project: 'beta', codexStatus: 'Codex running' },
    { id: 'resolved', project: 'alpha', manualDone: true },
  ] });
  const projects = groupProjects(entries.filter(entry => entry.lane === 'open'));
  assert.deepEqual(groupOpenStatuses(projects[0].entries).map(group => [group.name, group.entries.map(entry => entry.task.id)]), [
    ['Needs attention', ['waiting', 'failed-check']],
    ['Completed', ['completed-pr', 'merged', 'completed']],
    ['Running', ['running']],
    ['Other activity', ['unknown']],
  ]);
  assert.deepEqual(groupOpenStatuses(projects[1].entries).map(group => group.name), ['Running']);
  assert.deepEqual(groupOpenStatuses([]), []);
  assert.equal(entries[0].task.id, 'running');
});

test('combined filters preserve original project keys, and merged completion rules', () => {
  const now = new Date(2026, 11, 3, 12);
  const today = now.getTime() / 1000;
  const board = { tasks: [
    { id: 'active', project: 'jab', projectFolder: '/a/jab', instanceId: 'business', title: 'Waiting task', updatedAt: today, codexStatus: 'Waiting for input' },
    { id: 'merged', project: 'other', projectFolder: '/b/other', instanceId: 'personal', updatedAt: today, pullState: 'merged' },
    { id: 'closed', project: 'other', instanceId: 'business', updatedAt: today - 86400, pullState: 'closed' },
  ] };
  const entries = boardEntries(board);
  assert.equal(entries.find(e => e.task.id === 'merged').lane, 'resolved');
  assert.equal(entries.find(e => e.task.id === 'closed').lane, 'open');
  assert.deepEqual(filterEntries(entries, { project: '/a/jab', search: 'JAB', instance: 'business' }, now).map(e => e.task.id), ['active']);
  assert.deepEqual(filterEntries(entries, { attention: true }, now).map(e => e.task.id), ['active', 'closed']);
  assert.equal(filterEntries(entries, { today: false }, now).length, 3);
  assert.equal(groupProjects(filterEntries(entries, {}, now)).find(g => g.name === 'JAB').entries.length, 1);
});

test('Today includes a newly linked Todo without changing the chat activity date', () => {
  const now = new Date(2026, 11, 3, 12);
  const today = now.getTime() / 1000;
  const entries = boardEntries({ tasks: [
    { id: 'linked', manualDone: true, updatedAt: today - 86400, todoLinkedAt: today },
    { id: 'old', manualDone: true, updatedAt: today - 86400, todoLinkedAt: today - 86400 },
  ] });
  assert.deepEqual(filterEntries(entries, {}, now).map(e => e.task.id), ['linked']);
  assert.equal(filterEntries(entries, {}, new Date(2026, 11, 4, 12)).length, 0);
  assert.equal(entries[0].task.updatedAt, today - 86400);
});

test('Today limits only Resolved while preserving project and search filters', () => {
  const now = new Date(2026, 11, 3, 12);
  const yesterday = now.getTime() / 1000 - 86400;
  const entries = boardEntries({ tasks: [
    { id: 'later', project: 'alpha', title: 'Revisit this', later: true, updatedAt: yesterday },
    { id: 'open', project: 'alpha', updatedAt: yesterday },
    { id: 'resolved', manualDone: true, updatedAt: yesterday },
    { id: 'merged', pullState: 'merged', updatedAt: yesterday },
    { id: 'parent', manualDone: true, updatedAt: yesterday },
    { id: 'child', attachedParentId: 'parent', updatedAt: now.getTime() / 1000 },
  ] });
  assert.equal(entries[0].lane, 'later');
  assert.deepEqual(filterEntries(entries, {}, now).map(e => e.task.id), ['later', 'open', 'parent']);
  assert.equal(filterEntries(entries, { today: false }, now).length, 5);
  assert.equal(filterEntries(entries, { project: 'beta' }, now).length, 0);
  assert.equal(filterEntries(entries, { search: 'unrelated' }, now).length, 0);
});

test('sorts chats by latest status change and falls back to creation', () => {
  const entries = boardEntries({ tasks: [
    { id: 'newer-chat', createdAt: 200, updatedAt: 900 },
    { id: 'changed', createdAt: 100, statusChangedAt: 300 },
    { id: 'same-change-newer', createdAt: 150, statusChangedAt: 300 },
    { id: 'legacy', createdAt: 250 },
    { id: 'missing-date' },
  ] });
  const sorted = filterEntries(entries, { today: false });
  assert.deepEqual(sorted.filter(entry => entry.kind === 'chat').map(entry => entry.task.id),
    ['same-change-newer', 'changed', 'legacy', 'newer-chat', 'missing-date']);
  assert.deepEqual(filterEntries(entries, { today: false, sort: 'created' })
    .filter(entry => entry.kind === 'chat').map(entry => entry.task.id),
  ['legacy', 'newer-chat', 'same-change-newer', 'changed', 'missing-date']);
});

test('status categories follow displayed activity and resolved lane precedence', () => {
  const entries = boardEntries({ tasks: [
    { id: 'input', codexStatus: 'Waiting for input', pullState: 'open' },
    { id: 'approval', codexStatus: 'Waiting for approval' },
    { id: 'error', githubError: 'Unavailable', codexStatus: 'Last turn completed' },
    { id: 'running', codexStatus: 'Codex running', pullState: 'open' },
    { id: 'completed', codexStatus: 'Last turn completed', later: true },
    { id: 'pr', codexStatus: 'Last turn completed', pullState: 'open' },
    { id: 'merged', pullState: 'merged', codexStatus: 'Codex running' },
    { id: 'manual', manualDone: true, codexStatus: 'Waiting for input' },
    { id: 'automatic', autoResolve: { state: 'resolved' } },
    { id: 'reopened', pullState: 'merged', reopened: true },
    { id: 'unknown' },
  ] });
  assert.deepEqual(entries.map(entryStatusKey), [
    'attention', 'attention', 'attention', 'running', 'completed', 'pr',
    'merged', 'resolved', 'resolved', 'merged', 'other',
  ]);
  assert.ok(entries.every(entry => taskStatusFilters.some(status => status.id === entryStatusKey(entry))));
});

test('status choices combine with other filters, preserve sorting, and distinguish none from all', () => {
  const now = new Date(2026, 11, 6, 12);
  const today = now.getTime() / 1000;
  const entries = boardEntries({ tasks: [
    { id: 'new', title: 'Review table', project: 'demo', instanceId: 'desktop', codexStatus: 'Waiting for input', updatedAt: today, statusChangedAt: 300 },
    { id: 'held', title: 'Review table later', project: 'demo', instanceId: 'desktop', codexStatus: 'Last turn completed', later: true, updatedAt: today - 86400, statusChangedAt: 200 },
    { id: 'old', title: 'Review table', project: 'demo', instanceId: 'desktop', codexStatus: 'Last turn completed', updatedAt: today - 86400, statusChangedAt: 50 },
    { id: 'other-instance', title: 'Review table', project: 'demo', instanceId: 'laptop', codexStatus: 'Last turn completed', updatedAt: today },
    { id: 'other-project', title: 'Review table', project: 'other', instanceId: 'desktop', codexStatus: 'Last turn completed', updatedAt: today },
    { id: 'running', title: 'Review table', project: 'demo', instanceId: 'desktop', codexStatus: 'Codex running', updatedAt: today, statusChangedAt: 100 },
  ] });
  const options = { project: 'demo', instance: 'desktop', search: 'table', statuses: ['attention', 'completed'] };
  const ids = filters => filterEntries(entries, filters, now).map(entry => entry.task.id);
  assert.deepEqual(ids(options), ['new', 'held', 'old']);
  assert.deepEqual(ids({ ...options, attention: true }), ['new']);
  assert.deepEqual(ids({ ...options, statuses: [] }), []);
  assert.deepEqual(ids({ ...options, statuses: null }), ['new', 'held', 'running', 'old']);
  assert.deepEqual(ids({ ...options, statuses: taskStatusFilters.map(status => status.id) }), ids({ ...options, statuses: null }));
  assert.deepEqual(ids({ ...options, statuses: ['invalid'] }), []);
});

test('status filtering responds to new activity and manual lane changes in feed snapshots', () => {
  const task = { id: 'demo', codexStatus: 'Codex running' };
  const matching = task => filterEntries(boardEntries({ tasks: [task] }), { today: false, statuses: ['running'] });
  assert.equal(matching(task).length, 1);
  assert.equal(matching({ ...task, codexStatus: 'Last turn completed' }).length, 0);
  assert.equal(matching({ ...task, manualDone: true }).length, 0);
  assert.equal(matching({ ...task, later: true }).length, 1);
});


test('merged PRs have a distinct status and filter without changing lane resolution rules', () => {
  const task = { id: 'merged', pullState: 'merged', codexStatus: 'Last turn completed' };
  for (const change of [{}, { autoResolve: { state: 'resolved', reason: 'merge' } }, { manualDone: true }, { resolvePulls: false }]) {
    const [entry] = boardEntries({ tasks: [{ ...task, ...change }] });
    assert.deepEqual(entry.status, { kind: 'complete', label: 'PR merged', icon: 'merge' });
    assert.equal(entryStatusKey(entry), 'merged');
    assert.equal(entry.lane, change.resolvePulls === false ? 'open' : 'resolved');
    assert.equal(filterEntries([entry], { today: false, statuses: ['merged'] }).length, 1);
    assert.equal(filterEntries([entry], { today: false, statuses: ['completed'] }).length, 0);
    if (entry.lane === 'open') assert.equal(groupOpenStatuses([entry])[0].name, 'Completed');
  }
  assert.equal(taskStatus({ ...task, reopened: true }).label, 'PR merged');
  assert.equal(taskStatus({ ...task, reopened: true, codexStatus: 'Codex running' }).label, 'Codex running');
  assert.equal(taskStatus({ ...task, resolvePulls: false, codexStatus: 'Codex running' }).label, 'Codex running');
  assert.equal(taskStatus({ ...task, resolvePulls: false, codexStatus: 'Waiting for input' }).attention, true);
});

test('attached chats follow the loaded parent across lanes and search with optional orphans', () => {
  const entries = boardEntries({ tasks: [
    { id: 'child', title: 'Filter dates', attachedParentId: 'parent', manualDone: true },
    { id: 'parent', title: 'Report' },
    { id: 'same', title: 'Report' },
    { id: 'nested', attachedParentId: 'child' },
    { id: 'orphan', attachedParentId: 'missing' },
    { id: 'cycle', attachedParentId: 'cycle' },
  ] });
  assert.deepEqual(entries.map(entry => entry.task.id), ['parent', 'same', 'orphan', 'cycle']);
  assert.deepEqual(filterEntries(entries, { today: false }).map(entry => entry.task.id), ['parent', 'same']);
  assert.equal(filterEntries(entries, { today: false, showOrphans: true }).length, 4);
  assert.deepEqual(entries[0].children.map(entry => entry.task.id), ['child', 'nested']);
  assert.deepEqual(filterEntries(entries, { today: false, search: 'dates' }), [entries[0]]);
});

test('folder metadata and project keys stay inside their environment', () => {
  const shared = { projectFolder: '/workspace/demo', repository: 'example/demo' };
  const linux = { ...shared, id: 'one', environmentId: 'wsl:Debian' };
  const other = { id: 'two', environmentId: 'wsl:Ubuntu', projectFolder: shared.projectFolder };
  const entries = boardEntries({ tasks: [linux, other] });
  assert.equal(entries.find(entry => entry.task.id === 'two').task.repository, undefined);
  assert.notEqual(projectKey(linux), projectKey({ ...shared, environmentId: 'wsl:Ubuntu' }));
  assert.equal(projectLabel({ projectFolder: 'C:\\Users\\Zoë\\demo-project' }), 'Demo Project');
});

test('task tags support any, all, untagged, search and editing through a filter', () => {
  const entries = boardEntries({
    tags: [{ id: 'a', name: 'Frontend' }, { id: 'b', name: 'Bug' }],
    tasks: [
      { id: 'both', tagIds: ['a', 'b'], manualDone: true },
      { id: 'one', tagIds: ['b'] },
      { id: 'empty' },
    ],
  });
  const ids = options => filterEntries(entries, { today: false, ...options }).map(e => e.task.id);
  const tagIds = ['a', 'b'];
  assert.deepEqual(ids({ tagIds }), ['both', 'one']);
  assert.deepEqual(ids({ tagIds, match: 'all' }), ['both']);
  assert.deepEqual(ids({ tagIds, statuses: ['resolved'] }), ['both']);
  assert.deepEqual(ids({ tagIds: ['none'] }), ['empty']);
  assert.deepEqual(ids({ tagIds: ['none'], pinned: 'one' }), ['one', 'empty']);
  assert.deepEqual(ids({ search: 'FRONTend' }), ['both']);
});

test('custom columns retain older deferred tasks and merged pulls without hiding stale assignments', () => {
  const columns = [{ id: 'custom-review', name: 'In review', color: 'Amber' }];
  const task = { id: 'sample', later: true, columnId: 'custom-review', updatedAt: 1, pullState: 'merged' };
  const entries = boardEntries({ columns, tasks: [task] });
  assert.equal(entries[0].lane, 'custom-review');
  assert.equal(entries[0].status.label, 'PR merged');
  assert.equal(filterEntries(entries, { today: true }).length, 1);
  assert.equal(boardEntries({ columns: [], tasks: [task] })[0].lane, 'later');
  assert.equal(boardEntries({ columns, tasks: [{ ...task, manualDone: true }] })[0].lane, 'resolved');
});

test('auto-resolution follows the origin unless the card has an explicit override', () => {
  const settings = { enabled: false, generatedEnabled: true };
  const chat = { codexGenerated: true };
  assert.equal(taskAutoResolveEnabled({}, settings), false);
  assert.equal(taskAutoResolveEnabled(chat, settings), true);
  assert.equal(taskAutoResolveEnabled({ ...chat, autoResolveOverride: false }, settings), false);
  assert.equal(taskAutoResolveEnabled(chat, { enabled: true, generatedEnabled: false }), false);
  assert.equal(taskAutoResolveEnabled({ ...chat, autoResolveOverride: true }, { generatedEnabled: false }), true);
});

test('chooses a main checkout per profile without falling back to another profile or worktree', () => {
  const main = { instanceId: 'personal', mainProjectFolder: '/workspace/demo-project', projectOpenUrl: 'jab://personal/new' };
  const business = { ...main, instanceId: 'business', projectOpenUrl: 'jab://business/new' };
  const legacy = { instanceId: 'personal', projectOpenUrl: 'jab://personal/worktree' };
  const entries = [legacy, main, business, main].map(task => ({ task }));
  assert.deepEqual(projectLaunchTargets(entries), [business, main]);
  assert.deepEqual(projectLaunchTargets(entries.toReversed(), 'personal'), [main]);
  assert.deepEqual(projectLaunchTargets(entries, 'missing'), []);
  assert.deepEqual(projectLaunchTargets([{ task: legacy }, { task: { ...main, projectOpenUrl: null } }, { task: business }], 'personal'), []);
});

test('monitored sessions use source status and never become Codex project targets', () => {
  const task = { id: 'm', instanceId: 'claude-1', harness: 'claude', environmentId: 'wsl:Demo', projectOpenUrl: 'codex://project/example', codexStatus: 'Codex running' };
  const expected = { running: 'running', awaitingInput: 'attention', failed: 'attention', completed: 'completed', stale: 'other', unknown: 'other' };
  for (const [sourceStatus, filter] of Object.entries(expected)) {
    const [entry] = boardEntries({ tasks: [{ ...task, sourceStatus }] });
    assert.equal(entryStatusKey(entry), filter);
    assert.doesNotMatch(entry.status.label, /Codex/);
  }
  assert.equal(taskStatus({ ...task, sourceStatus: 'stale' }).label, 'Stale');
  const stale = boardEntries({ tasks: [{ ...task, sourceStatus: 'stale', codexStatus: 'Last turn completed' }] });
  assert.equal(groupOpenStatuses(stale)[0].key, 'other');
  const entries = boardEntries({ tasks: [task, { id: 'c', instanceId: 'demo' }] });
  assert.deepEqual(projectLaunchTargets(entries), []);
  const ids = filters => filterEntries(entries, filters).map(entry => entry.task.id);
  assert.deepEqual(ids({ environment: 'local', harness: 'codex' }), ['c']);
  assert.deepEqual(ids({ environment: 'wsl:Demo', harness: 'claude', instance: 'claude-1' }), ['m']);
  assert.deepEqual(ids({ environment: 'local', harness: 'claude' }), []);
});

test('uses local resolution today only for monitors without source dates', () => {
  const now = new Date(2026, 0, 3, 12);
  const task = { harness: 'cursor', instanceId: 'editor', sourceStatus: 'stale', manualDone: true, resolvedAt: now.getTime() / 1000 };
  const entries = boardEntries({ tasks: [
    { ...task, id: 'undated' },
    { ...task, id: 'old', createdAt: task.resolvedAt - 86400 },
    { ...task, id: 'legacy', harness: undefined },
  ] });
  assert.deepEqual(filterEntries(entries, {}, now).map(entry => entry.task.id), ['undated']);
  assert.equal(filterEntries(entries, { today: false }, now).length, 3);
});
