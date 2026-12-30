import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { change } from './harnesses/source.mjs';

const project = '/workspace/demo-project';
const native = '11111111-2222-4333-8444-555555555555';
const expected = [
  ['user', 'Check alpha'],
  ['assistant', 'Alpha ready'],
  ['user', 'Check beta'],
  ['assistant', 'Beta ready'],
];
const read = (path) => readFileSync(path, 'utf8');
const parse = (path) => JSON.parse(read(path));
const records = (path) =>
  read(path)
    .split('\n')
    .slice(0, -1)
    .map((row) => JSON.parse(row));
function disposable(t) {
  const root = mkdtempSync(join(tmpdir(), 'jab-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Claude project v1: partial record, committed append, duplicate UUID and replacement', (t) => {
  const root = disposable(t);
  const file = join(
    root,
    'claude/projects/-workspace-demo-project',
    native + '.jsonl',
  );
  assert.throws(() => change('.', 'first'));
  assert.throws(() => change(root, 'partial'));
  for (const [stage, length] of [
    ['first', 2],
    ['partial', 2],
    ['second', 4],
    ['duplicate', 5],
    ['rotate', 4],
  ]) {
    const before = existsSync(file) && statSync(file).ino;
    change(root, stage);
    const rows = records(file);
    assert.equal(rows.length, length);
    assert.equal(read(file).endsWith('\n'), stage !== 'partial');
    if (stage === 'rotate') assert.notEqual(statSync(file).ino, before);
    const unique = new Map(rows.map((row) => [row.uuid, row]));
    assert.deepEqual(
      [...unique.values()].map(
        ({ sessionId, cwd, message: { role, content } }) => {
          assert.equal(sessionId, native);
          assert.equal(cwd, project);
          return [
            role,
            typeof content === 'string' ? content : content[0].text,
          ];
        },
      ),
      expected.slice(0, Math.min(length, 4)),
    );
  }
});

test('OpenCode 1.19.6 SQLite: generation, session ownership and ordered parts', (t) => {
  const root = disposable(t);
  for (const stage of ['first', 'partial', 'second']) {
    change(root, stage);
    const db = new DatabaseSync(join(root, 'opencode/opencode.db'), {
      readOnly: true,
    });
    try {
      const sessions = db
        .prepare('SELECT id,version,directory FROM session')
        .all();
      assert.deepEqual(
        sessions.map((s) => [s.id, s.version, s.directory]),
        [['ses_demo', '1.19.6', project]],
      );
      const messages = db
        .prepare(
          `SELECT json_extract(m.data,'$.role') AS role,json_extract(p.data,'$.text') AS text
        FROM message m JOIN part p ON p.message_id=m.id AND p.session_id=m.session_id
        WHERE m.session_id='ses_demo' ORDER BY m.time_created,p.time_created`,
        )
        .all();
      assert.deepEqual(
        messages.map((m) => [m.role, m.text]),
        expected.slice(0, stage === 'second' ? 4 : 2),
      );
    } finally {
      db.close();
    }
  }
});

test('Cursor project v1: editor history survives missing CLI and signed-out terminal, ACP is metadata only', (t) => {
  const root = disposable(t);
  change(root, 'first');
  const file = join(
    root,
    'cursor/projects/workspace-demo-project/agent-transcripts',
    native,
    native + '.jsonl',
  );
  const meta = join(root, 'cursor/chats/demo', native, 'meta.json');
  const transcript = () =>
    records(file).map(({ role, message }) => [role, message.content[0].text]);
  const profiles = parse(join(root, 'cursor-probes.json'));
  assert.deepEqual(
    profiles.map((p) => [p.profile, p.installation, p.authentication]),
    [
      ['editor', 'missing', 'unknown'],
      ['terminal', 'installed', 'signedOut'],
      ['acp', 'unknown', 'unknown'],
    ],
  );
  const acp = parse(join(root, profiles[2].metadata));
  assert.deepEqual(acp, { sessionId: native, cwd: project, title: 'ACP only' });
  assert.equal(parse(meta).cwd, project);
  assert.deepEqual(transcript(), expected.slice(0, 2));
  for (const stage of ['partial', 'second', 'duplicate', 'rotate'])
    change(root, stage);
  assert.equal(existsSync(meta), false);
  const matches = parse(join(root, 'workspaces.json')).filter(
    (path) => path.slice(1).replaceAll('/', '-') === 'workspace-demo-project',
  );
  assert.equal(matches.length, 2);
  assert.deepEqual(transcript(), expected);
  assert.throws(
    () => read(join(root, profiles[1].transcript, native + '.jsonl')),
    { code: 'ENOENT' },
  );
  assert.equal(parse(join(root, 'cursor-acp.json')).sessionId, native);
});

test('Custom JSONL v1: relative pattern, malformed field, escape and unknown status after append', (t) => {
  const root = disposable(t);
  change(root, 'first');
  const config = parse(join(root, 'mapping.json'));
  const valid = ({
    version,
    pattern,
    id,
    time,
    role,
    message,
    project,
    status,
  }) =>
    version === 1 &&
    pattern === '*.jsonl' &&
    [id, time, role, message, project, status].every(
      (field) => typeof field === 'string' && field.length,
    );
  assert.ok(valid(config));
  for (const name of ['malformed', 'escape'])
    assert.ok(!valid(parse(join(root, name + '.json'))));
  assert.equal(parse(join(root, 'outside.jsonl')).session, 'outside');
  const readMapped = () =>
    records(join(root, 'custom/demo.jsonl')).map((row) => [
      row[config.id],
      row[config.time],
      row[config.project],
      row[config.role],
      row[config.message],
      row[config.status] === config.running ? 'running' : 'unknown',
    ]);
  const first = [
    's1',
    '2026-01-02T03:04:05Z',
    project,
    'assistant',
    'Checking tests',
    'running',
  ];
  assert.deepEqual(readMapped(), [first]);
  change(root, 'partial');
  change(root, 'second');
  assert.deepEqual(readMapped(), [
    first,
    ['s1', '2026-01-02T03:04:06Z', project, 'assistant', 'Waiting', 'unknown'],
  ]);
});

const peer = fileURLToPath(new URL('./harnesses/acp.mjs', import.meta.url));
for (const mode of ['timeout', 'disconnect', 'none', 'list', 'replay']) {
  test('ACP v1 stdio / ' + mode, { timeout: 10000 }, async (t) => {
    const cwd = disposable(t);
    const log = join(cwd, 'requests');
    const env = { PATH: '', HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd };
    for (const key of [
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_CACHE_HOME',
      'TMP',
      'TEMP',
    ]) {
      env[key] = join(cwd, key);
      mkdirSync(env[key]);
    }
    const child = spawn(process.execPath, [peer, mode, log], { cwd, env });
    t.after(() => child.kill());
    const closed = once(child, 'close');
    const response = [];
    child.stdout
      .setEncoding('utf8')
      .on('data', (chunk) => response.push(chunk));
    const send = (id, method, params = {}) =>
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n',
      );
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (mode !== 'none') send(2, 'session/list');
    if (['list', 'replay'].includes(mode))
      send(3, 'session/list', { cursor: 'next' });
    if (mode === 'replay')
      send(4, 'session/load', {
        sessionId: native,
        cwd: project,
        mcpServers: [],
      });
    if (mode === 'timeout') {
      await once(child.stdout, 'data');
      const timer = setTimeout(() => child.kill(), 100);
      const [, signal] = await closed;
      clearTimeout(timer);
      assert.equal(signal, 'SIGTERM');
    } else {
      child.stdin.end();
      const [code] = await closed;
      assert.equal(code, mode === 'disconnect' ? 2 : 0);
    }
    const messages = response
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const caps = messages[0].result.agentCapabilities;
    assert.equal(!!caps.sessionCapabilities.list, mode !== 'none');
    assert.equal(caps.loadSession, mode === 'replay');
    const requests = records(log);
    assert.deepEqual(
      requests.map((r) => r.method),
      [
        'initialize',
        ...(mode === 'none' ? [] : ['session/list']),
        ...(['list', 'replay'].includes(mode) ? ['session/list'] : []),
        ...(mode === 'replay' ? ['session/load'] : []),
      ],
    );
    if (['list', 'replay'].includes(mode)) {
      assert.equal(messages[1].result.nextCursor, requests[2].cursor);
      assert.deepEqual(
        messages
          .slice(1, 3)
          .flatMap((r) => r.result.sessions.map((s) => s.sessionId)),
        [native, native, 's2'],
      );
    } else assert.equal(messages.length, 1);
    if (mode === 'replay') {
      assert.deepEqual(
        messages
          .filter((m) => m.method === 'session/update')
          .map(({ params: { update } }) => [
            update.sessionUpdate,
            update.content.text,
          ]),
        [
          ['user_message_chunk', 'Check alpha'],
          ['agent_message_chunk', 'Alpha ready'],
        ],
      );
    }
  });
}

test('ACP refuses writes and permission responses', (t) => {
  const cwd = disposable(t);
  for (const method of [
    'session/new',
    'session/prompt',
    'session/resume',
    undefined,
  ]) {
    const log = join(cwd, 'denied');
    const result = spawnSync(process.execPath, [peer, 'replay', log], {
      cwd,
      env: { HOME: cwd, PATH: '' },
      input:
        JSON.stringify({ id: 1, method, result: { outcome: 'selected' } }) +
        '\n',
      timeout: 5000,
    });
    assert.equal(result.status, 3);
  }
  assert.equal(records(join(cwd, 'denied')).length, 4);
});
