import { briefingRequest } from './briefing.mjs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { preferenceKeys } from '../../public/preferences.js';

function promptPreview(prompt) {
  const clean = prompt.trim().replace(/\s+/gu, ' ');
  const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let count = 0;
  for (const { index } of characters.segment(clean)) {
    if (count++ === 60) return clean.slice(0, index).trimEnd() + '…';
  }
  return clean;
}

export function createSnapshot() {
  const now = Date.now();
  const task = (id, title, codexStatus, extra = {}) => ({
    id,
    title,
    codexStatus,
    instanceId: 'demo',
    threadId: id,
    project: 'demo-project',
    cwd: '/workspace/demo-project',
    projectFolder: '/workspace/demo-project',
    mainProjectFolder: '/workspace/demo-project',
    projectOpenUrl: 'codex://project/demo',
    openUrl: `codex://threads/${id}`,
    createdAt: Math.floor(now / 1000),
    updatedAt: Math.floor(now / 1000),
    statusChangedAt: Math.floor(now / 1000),
    ...extra,
  });
  return {
    serverNow: now,
    mcp: {
      enabled: false,
      instanceIds: [],
      projects: [],
      notes: false,
      excerpts: false,
      chats: false,
      briefings: false,
      command: '/Applications/JAB.app/Contents/MacOS/jab',
    },
    lastSync: now,
    refreshing: false,
    githubRefreshing: false,
    sources: {},
    hasMore: true,
    historySince: Math.floor(now / 1000) - 86400,
    loadedDays: 1,
    instances: [{ id: 'demo', name: 'Codex', enabled: true, custom: false }],
    autoResolve: {
      enabled: false,
      resolvePulls: true,
      delaySeconds: 30,
      shortTaskSeconds: 120,
      maxUserMessages: 3,
    },
    columnLayout: {
      collapsedColumns: ['later', 'resolved'],
      widthMode: 'full',
      revision: 1,
    },
    tags: [],
    drafts: [],
    tasks: [
      task('demo-running', 'Improve keyboard navigation', 'Codex running', {
        turn: { id: 'turn-running', startedAt: now - 90000 },
        note: 'Keep shortcuts consistent across views.',
      }),
      task('demo-waiting', 'Review the settings flow', 'Waiting for input'),
      task('demo-complete', 'Add a compact list view', 'Last turn completed', {
        turn: {
          id: 'turn-complete',
          startedAt: now - 180000,
          completedAt: now - 30000,
        },
        pull: {
          number: 42,
          url: 'https://github.com/example/demo-project/pull/42',
        },
        pullState: 'open',
      }),
      task(
        'demo-later',
        'Explore saved project filters',
        'Last turn completed',
        { later: true },
      ),
      task('demo-resolved', 'Document local setup', 'Last turn completed', {
        manualDone: true,
        resolvedAt: Math.floor(now / 1000),
      }),
    ],
  };
}

function updateTagCounts(board) {
  for (const tag of board.tags) {
    const overlaps = new Map();
    tag.taskCount = 0;
    for (const task of board.tasks) {
      if (!task.tagIds?.includes(tag.id)) continue;
      tag.taskCount++;
      for (const id of task.tagIds) {
        if (id !== tag.id) overlaps.set(id, (overlaps.get(id) || 0) + 1);
      }
    }
    tag.overlaps = Object.fromEntries(overlaps);
  }
}

export async function startFixtureServer(port = 4199) {
  let board = createSnapshot();
  const reports = new Map();
  const prompts = new Map();
  let calls = [];
  let failures = {};
  let delays = {};
  let generation = 0;
  let preferences = Object.create(null);
  let preferencesImported = false;
  const clients = new Set();
  const publish = () => {
    updateTagCounts(board);
    board.serverNow = Date.now();
    for (const client of clients)
      client.write(`event: board\ndata: ${JSON.stringify(board)}\n\n`);
  };
  const server = createServer(async (req, res) => {
    const scenario = generation;
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (url.pathname === '/__fixture/health') return json({ ready: true });
      if (url.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
        res.write(`event: board\ndata: ${JSON.stringify(board)}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      let raw = '';
      if (!['GET', 'HEAD'].includes(req.method))
        for await (const chunk of req) raw += chunk;
      const data = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/__fixture/reset') {
        generation++;
        board = createSnapshot();
        reports.clear();
        prompts.clear();
        calls = [];
        failures = {};
        delays = {};
        preferences = Object.create(null);
        preferencesImported = false;
        publish();
        return json(board);
      }
      if (url.pathname === '/__fixture/state')
        return json({ board, calls, preferences, preferencesImported });
      if (url.pathname === '/__fixture/update') {
        if (data.task)
          Object.assign(
            board.tasks.find((task) => task.id === data.task.id),
            data.task,
          );
        if (data.board) Object.assign(board, data.board);
        if (data.todoPrompt)
          prompts.set(data.todoPrompt.id, { prompt: data.todoPrompt.prompt });
        if (data.preferences) Object.assign(preferences, data.preferences);
        publish();
        return json(board);
      }
      if (url.pathname === '/__fixture/fail') {
        failures[data.path] = data;
        return json({});
      }
      if (url.pathname === '/__fixture/delay') {
        delays[data.path] = data.ms;
        return json({});
      }
      if (scenario !== generation)
        return json({ error: 'Scenario reset' }, 410);
      calls.push({ path: url.pathname, method: req.method, data });
      if (delays[url.pathname])
        await new Promise((resolve) =>
          setTimeout(resolve, delays[url.pathname]),
        );
      if (scenario !== generation)
        return json({ error: 'Scenario reset' }, 410);
      if (failures[url.pathname]) {
        const failure = failures[url.pathname];
        if ((failure.times ?? 1) <= 1) delete failures[url.pathname];
        else failure.times -= 1;
        return json(
          { error: failure.error || 'The action could not be completed.' },
          failure.status || 503,
        );
      }
      if (url.pathname === '/api/agents/detect') return json({ profiles: [] });
      if (url.pathname === '/api/preferences') {
        if (req.method === 'GET') return json(preferences);
        if (req.method !== 'POST')
          return json({ error: 'Method not allowed' }, 405);
        const importing = Object.hasOwn(data, 'legacy');
        const values = importing ? data.legacy : data.changes;
        if (
          !values ||
          typeof values !== 'object' ||
          Array.isArray(values) ||
          Object.entries(values).some(
            ([key, value]) =>
              !preferenceKeys.includes(key) ||
              (typeof value !== 'string' && (value !== null || importing)),
          )
        )
          return json({ error: 'Invalid preference values' }, 400);
        if (!importing || !preferencesImported) {
          for (const [key, value] of Object.entries(values)) {
            if (value === null) delete preferences[key];
            else if (!importing || !Object.hasOwn(preferences, key))
              preferences[key] = value;
          }
          if (importing) preferencesImported = true;
        }
        return json(preferences);
      }
      if (url.pathname === '/api/mcp/settings') {
        board.mcp = { ...data, command: board.mcp.command };
        publish();
        return json(board);
      }
      if (url.pathname === '/api/briefing/models') {
        return json({
          models: [
            {
              slug: 'demo-large',
              name: 'Demo Large',
              efforts: ['low', 'medium', 'high'],
            },
            {
              slug: 'demo-small',
              name: 'Demo Small',
              efforts: ['low', 'medium'],
            },
          ],
        });
      }
      if (url.pathname === '/api/briefing/settings') {
        if (
          ['instanceId', 'notes', 'chats', 'context', 'other'].some(
            (key) => (board.briefing?.[key] ?? false) !== (data[key] ?? false),
          )
        )
          reports.clear();
        board.briefing = data;
        publish();
        return json(board);
      }
      if (
        [
          '/api/briefing/history',
          '/api/briefing/generate',
          '/api/briefing/groups',
        ].includes(url.pathname)
      ) {
        return json(briefingRequest(board, reports, url.pathname, data));
      }
      if (url.pathname === '/api/board') return json(board);
      if (url.pathname === '/api/browse-folder')
        return json('/workspace/design lab');
      if (url.pathname === '/api/projects')
        return json([
          {
            name: 'Demo Project',
            path: '/workspace/demo-project',
            lastUsed: 200,
            projectOpenUrl: 'codex://project/demo',
          },
          {
            name: 'Sample Tools',
            path: '/workspace/sample-tools',
            lastUsed: 100,
            projectOpenUrl: 'codex://project/sample',
          },
        ]);
      if (url.pathname.startsWith('/api/chats/')) {
        const id = url.pathname.split('/').at(-1);
        return json({
          id,
          title:
            board.tasks.find((task) => task.id === id)?.title || 'Demo task',
          project: 'demo-project',
          instance: 'Codex',
          openUrl: `codex://threads/${id}`,
          nextCursor: url.searchParams.has('before') ? null : 'earlier',
          messages: url.searchParams.has('before')
            ? [{ role: 'You', text: 'An earlier saved request.' }]
            : [
                {
                  role: 'You',
                  text: '[$demo](/workspace/demo-project/SKILL.md) Keep the current interface and keyboard behavior.',
                },
                {
                  role: 'Assistant',
                  text: 'Verified **keyboard navigation**.\n\n- Preserved focus\n- Kept the existing styles\n\n[Reference](https://example.com)\n\n![Image description](https://example.com/image.png)\n\n<script>alert(1)</script>',
                },
              ],
        });
      }
      if (req.method === 'POST') {
        if (url.pathname === '/api/todo/skills') {
          return json(
            [
              {
                name: 'accessibility',
                description: 'Check keyboard and screen reader support.',
              },
              {
                name: 'design-review',
                description: 'Review spacing, type and color contrast.',
              },
              {
                name: 'review-tools',
                description: 'Check the tools used to build the project.',
              },
              {
                name: 'write-tests',
                description: 'Add regression tests for changed behavior.',
              },
            ].map((skill) => ({
              ...skill,
              path: '/workspace/skills/' + skill.name + '/SKILL.md',
            })),
          );
        }
        if (url.pathname === '/api/todo/detail') {
          if (!prompts.has(data.id))
            return json({ error: 'Todo not found' }, 404);
          return json(prompts.get(data.id));
        }
        if (url.pathname === '/api/todo') {
          const { action, id, prompt, title, note, instanceId, cwd } = data;
          const draft = board.drafts.find((row) => row.id === id);
          const remove = () => {
            board.drafts = board.drafts.filter((row) => row.id !== id);
            prompts.delete(id);
          };
          if (action === 'open' && draft?.openUrl) return json(board);
          if (action === 'save' && (!draft || draft.status === 'draft')) {
            const fields = {
              id,
              title: title.trim(),
              preview: title.trim() ? undefined : promptPreview(prompt),
              savedAt: Date.now(),
              note,
              instanceId,
              cwd,
              browsed: data.browsed,
              model: data.model,
              reasoning: data.reasoning,
              status: 'draft',
            };
            if (draft) Object.assign(draft, fields);
            else board.drafts.push(fields);
            prompts.set(id, { prompt, skills: data.skills });
          } else if (action === 'delete' && draft) {
            remove();
          } else if (
            (action === 'send' && draft?.status === 'draft') ||
            (action === 'queue' && draft?.status === 'created') ||
            (action === 'wake' &&
              ['queued', 'uncertain'].includes(draft?.status))
          ) {
            // Simulate the sync that observes the first user message in the new chat.
            const now = Math.floor(Date.now() / 1000);
            const uncertain = draft.status === 'uncertain';
            board.tasks.push({
              id,
              title: uncertain
                ? 'Existing chat activity'
                : draft.title || draft.preview,
              note: uncertain ? '' : draft.note,
              instanceId: draft.instanceId,
              project: draft.cwd.split('/').at(-1),
              projectFolder: draft.cwd,
              cwd: draft.cwd,
              openUrl:
                draft.openUrl ||
                `jab://${draft.instanceId}/threads/${crypto.randomUUID()}`,
              codexStatus: 'Codex running',
              createdAt: now,
              updatedAt: now,
              userMessageCount: 1,
            });
            if (uncertain)
              Object.assign(draft, { status: 'review', error: null });
            else remove();
          } else {
            return json({ error: 'Todo changed. Refresh and try again.' }, 409);
          }
        }
        if (url.pathname === '/api/columns') {
          const movedTaskIds = [];
          const targets = new Set(data.columns.map((c) => c.id));
          for (const task of board.tasks) {
            let to = data.assignments?.find((a) => a.id === task.id)?.to;
            if (!to && task.columnId && !targets.has(task.columnId)) {
              to = data.deleteTo;
              movedTaskIds.push(task.id);
            }
            if (to) {
              task.later = to !== 'open' && to !== 'resolved';
              task.columnId = to.startsWith('custom-') ? to : undefined;
              task.manualDone = to === 'resolved';
              task.reopened = !task.manualDone;
            }
          }
          board.columns = data.columns;
          board.columnLayout.collapsedColumns =
            board.columnLayout.collapsedColumns.filter(
              (id) => id === 'todo' || targets.has(id),
            );
          board.columnLayout.revision++;
          publish();
          return json({ ...board, movedTaskIds });
        }
        const match = url.pathname.match(/^\/api\/tasks\/([^/]+)\/([^/]+)$/);
        if (match) {
          const task = board.tasks.find((task) => task.id === match[1]);
          if (!task) return json({ error: 'Task not found' }, 404);
          if (match[2] === 'done') {
            task.manualDone = data.done;
            task.resolvedAt = data.done ? Date.now() / 1000 : null;
            delete task.columnId;
            task.later = false;
            if (!data.done) {
              task.later = false;
              task.reopened = true;
            }
          }
          if (match[2] === 'later') {
            task.later = data.later;
            task.columnId = data.columnId;
            task.reopened = true;
            if (data.later) task.manualDone = false;
          }
          if (match[2] === 'rename') task.title = data.title;
          if (match[2] === 'note') task.note = data.note;
          if (match[2] === 'auto-resolve')
            task.autoResolveOverride = data.enabled;
          if (match[2] === 'cancel-auto-resolve')
            task.autoResolve = { ...task.autoResolve, state: 'cancelled' };
          if (match[2] === 'pull')
            task.pull = data.url
              ? { number: Number(data.url.split('/').at(-1)), url: data.url }
              : undefined;
          task.statusChangedAt = Math.floor(Date.now() / 1000);
        }
        if (url.pathname === '/api/tag') {
          const { action, name, color, taskId, target } = data;
          const creating =
            action === 'create' || (action === 'save' && !data.id);
          const id = creating ? crypto.randomUUID() : data.id;
          const existing = board.tags.find((t) => t.id === id);
          if (!creating && !existing)
            return json({ error: 'Tag was not found.' }, 404);
          if (creating) board.tags.push({ id, name, color });
          else if (action === 'update' || action === 'save')
            Object.assign(existing, { name, color });
          if (action === 'delete' || action === 'merge') {
            if (
              action === 'merge' &&
              (id === target || !board.tags.some((t) => t.id === target))
            )
              return json({ error: 'Choose another tag.' }, 400);
            board.tags = board.tags.filter((t) => t.id !== id);
            for (const task of board.tasks) {
              if (!task.tagIds?.includes(id)) continue;
              task.tagIds = task.tagIds.filter((key) => key !== id);
              if (action === 'merge' && !task.tagIds.includes(target))
                task.tagIds.push(target);
            }
          }
          if (action === 'create' || action === 'assign' || action === 'save') {
            const assign = creating || data.assigned;
            const add = new Set(
              action === 'save' ? data.add : assign ? [taskId] : [],
            );
            const remove = new Set(
              action === 'save' ? data.remove : assign ? [] : [taskId],
            );
            for (const task of board.tasks) {
              if (add.has(task.id))
                task.tagIds = [...new Set([...(task.tagIds || []), id])];
              if (remove.has(task.id))
                task.tagIds = task.tagIds?.filter((key) => key !== id);
            }
          }
        }
        if (url.pathname === '/api/column-layout')
          board.columnLayout = {
            ...data,
            revision: board.columnLayout.revision + 1,
          };
        if (url.pathname === '/api/settings')
          board.autoResolve = data.autoResolve;
        if (url.pathname === '/api/instances')
          board.instances = data.map((instance, index) => ({
            ...instance,
            id: instance.id || `demo-custom-${index}`,
            custom: Boolean(
              instance.home ||
              board.instances.find((previous) => previous.id === instance.id)
                ?.custom,
            ),
          }));
        if (url.pathname === '/api/history/more') {
          if (!data.since) board.hasMore = false;
          else {
            const start = new Date(data.since + 'T00:00:00').getTime();
            const midnight = new Date().setHours(0, 0, 0, 0);
            const days = Math.round((midnight - start) / 86400000);
            if (!Number.isFinite(days) || days < 0 || days > 365)
              return json({ error: 'Invalid history date' }, 400);
            board.historySince = Math.min(board.historySince, start / 1000);
            board.loadedDays = Math.max(board.loadedDays, days);
            board.hasMore = board.loadedDays < 365;
            board.historyStatus = null;
            if (!board.tasks.some((task) => task.id === 'demo-history'))
              board.tasks.push({
                id: 'demo-history',
                title: 'Review archived shortcuts',
                instanceId: 'demo',
                project: 'demo-project',
                projectFolder: '/workspace/demo-project',
                manualDone: true,
                createdAt: start / 1000,
                updatedAt: start / 1000,
                statusChangedAt: start / 1000,
              });
          }
        }
        if (url.pathname === '/api/refresh') board.lastSync = Date.now();
        publish();
        return json(board);
      }
      json({ error: 'Unknown fixture endpoint' }, 404);
    } catch (error) {
      json({ error: error.message }, 500);
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startFixtureServer(Number(process.env.JAB_FIXTURE_PORT || 4199));
  console.log('Synthetic board API listening on localhost.');
}
