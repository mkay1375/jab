// External writer. Never open an existing profile outside the disposable fixture tree.
import {
  lstatSync,
  readFileSync,
  readdirSync,
  appendFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mapping from './mapping.json' with { type: 'json' };

const project = '/workspace/demo-project';
const id = '11111111-2222-4333-8444-555555555555';
const lines = ['Check alpha', 'Alpha ready', 'Check beta', 'Beta ready'].map(
  (text, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    text,
    at: '2026-01-02T03:04:0' + (i + 1) + 'Z',
  }),
);
const line = (record) => JSON.stringify(record) + '\n';

function openCode(path, initial) {
  const db = new DatabaseSync(path);
  try {
    if (initial) {
      // Only the columns needed for discovery in the 1.19.6 SQLite layout.
      db.exec(`
        CREATE TABLE project(id TEXT PRIMARY KEY, worktree TEXT);
        CREATE TABLE session(id TEXT PRIMARY KEY, project_id TEXT, directory TEXT,
          title TEXT, version TEXT, time_created INTEGER, time_updated INTEGER,
          time_archived INTEGER, parent_id TEXT);
        CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER,
          time_updated INTEGER, data TEXT);
        CREATE TABLE part(id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT,
          time_created INTEGER, time_updated INTEGER, data TEXT);
      `);
      db.prepare('INSERT INTO project VALUES (?,?)').run('demo', project);
      db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?)').run(
        'ses_demo',
        'demo',
        project,
        'Demo',
        '1.19.6',
        Date.parse(lines[0].at),
        Date.parse(lines[1].at),
        null,
        null,
      );
    }
    db.exec('BEGIN');
    for (const i of initial ? [0, 1] : [2, 3]) {
      const { at, role, text } = lines[i];
      const time = Date.parse(at);
      const data = {
        role,
        time: { created: time, completed: time },
        finish: 'stop',
      };
      db.prepare('INSERT INTO message VALUES (?,?,?,?,?)').run(
        'msg_' + i,
        'ses_demo',
        time,
        time,
        JSON.stringify(data),
      );
      db.prepare('INSERT INTO part VALUES (?,?,?,?,?,?)').run(
        'prt_' + i,
        'ses_demo',
        'msg_' + i,
        time,
        time,
        JSON.stringify({ type: 'text', text }),
      );
      db.prepare('UPDATE session SET time_updated=?').run(time);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function change(root, stage) {
  if (!root || !isAbsolute(root) || !lstatSync(root).isDirectory())
    throw new Error('Expected absolute disposable directory');
  const marker = join(root, '.jab-fixture');
  if (stage === 'first') {
    if (readdirSync(root).length)
      throw new Error('Expected empty disposable directory');
    writeFileSync(marker, 'synthetic-v1', { flag: 'wx' });
  } else {
    if (
      !lstatSync(marker).isFile() ||
      readFileSync(marker, 'utf8') !== 'synthetic-v1'
    )
      throw new Error('Missing fixture marker');
    for (const entry of readdirSync(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (
        !entry.isDirectory() &&
        (!entry.isFile() ||
          lstatSync(join(entry.parentPath, entry.name)).nlink !== 1)
      ) {
        throw new Error('Unexpected fixture entry');
      }
    }
  }
  const claude = join(
    root,
    'claude/projects/-workspace-demo-project',
    id + '.jsonl',
  );
  const cursor = join(
    root,
    'cursor/projects/workspace-demo-project/agent-transcripts',
    id,
    id + '.jsonl',
  );
  const meta = join(root, 'cursor/chats/demo', id, 'meta.json');
  const custom = join(root, 'custom/demo.jsonl');
  const claudeRows = lines.map(({ role, text, at }, i) =>
    line({
      type: role,
      sessionId: id,
      cwd: project,
      timestamp: at,
      uuid: id.slice(0, -1) + i,
      parentUuid: i ? id.slice(0, -1) + (i - 1) : null,
      message: {
        role,
        content: role === 'user' ? text : [{ type: 'text', text }],
        ...(role === 'assistant' && { stop_reason: 'end_turn' }),
      },
    }),
  );
  const cursorRows = lines.map(({ role, text }) =>
    line({ role, message: { content: [{ type: 'text', text }] } }),
  );
  const sql = join(root, 'opencode/opencode.db');
  switch (stage) {
    case 'first':
      for (const path of [claude, cursor, custom, sql, meta])
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(claude, claudeRows.slice(0, 2).join(''));
      writeFileSync(cursor, cursorRows.slice(0, 2).join(''));
      // Independent simulated probes. No credential lookup or real agent process.
      writeFileSync(
        join(root, 'cursor-probes.json'),
        line([
          {
            profile: 'editor',
            installation: 'missing',
            authentication: 'unknown',
            transcript: 'cursor',
          },
          {
            profile: 'terminal',
            installation: 'installed',
            authentication: 'signedOut',
            transcript: 'terminal',
          },
          {
            profile: 'acp',
            installation: 'unknown',
            authentication: 'unknown',
            metadata: 'cursor-acp.json',
          },
        ]),
      );
      writeFileSync(
        meta,
        line({ chatId: id, cwd: project, name: 'Demo', title: 'Demo' }),
      );
      writeFileSync(
        join(root, 'cursor-acp.json'),
        line({ sessionId: id, cwd: project, title: 'ACP only' }),
      );
      writeFileSync(
        join(root, 'workspaces.json'),
        line([project, '/workspace/demo/project']),
      );
      writeFileSync(
        custom,
        line({
          session: 's1',
          at: '2026-01-02T03:04:05Z',
          cwd: project,
          role: 'assistant',
          text: 'Checking tests',
          state: 'busy',
        }),
      );
      writeFileSync(join(root, 'mapping.json'), line(mapping));
      writeFileSync(join(root, 'malformed.json'), line({ ...mapping, id: 1 }));
      writeFileSync(
        join(root, 'escape.json'),
        line({ ...mapping, pattern: '../outside.jsonl' }),
      );
      writeFileSync(join(root, 'outside.jsonl'), line({ session: 'outside' }));
      openCode(sql, true);
      break;
    case 'partial':
      appendFileSync(claude, claudeRows[2].slice(0, 45));
      break;
    case 'second':
      appendFileSync(claude, claudeRows[2].slice(45) + claudeRows[3]);
      appendFileSync(cursor, cursorRows.slice(2).join(''));
      appendFileSync(
        custom,
        line({
          session: 's1',
          at: '2026-01-02T03:04:06Z',
          cwd: project,
          role: 'assistant',
          text: 'Waiting',
          state: 'unmapped',
        }),
      );
      openCode(sql, false);
      break;
    case 'duplicate':
      appendFileSync(claude, claudeRows[3]);
      break;
    case 'rotate':
      writeFileSync(claude + '.new', claudeRows.join(''));
      renameSync(claude + '.new', claude);
      renameSync(meta, meta + '.removed');
      break;
    default:
      throw new Error('Unknown fixture stage');
  }
}

if (import.meta.main) change(process.argv[2], process.argv[3]);
