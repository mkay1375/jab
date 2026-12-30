// Runs inside the networkless container. Only sanitized checkpoints leave stdout.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { DatabaseSync, backup } from 'node:sqlite';
import { promisify } from 'node:util';

const [, , tool, version, observe] = process.argv;
const claude = tool === 'claude';
const questions = ['Check alpha', 'Check beta', 'Check offline'];
const answers = ['Alpha ready', 'Beta ready'];
const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
let stage = 'sandbox';
let turn = 0;
let requests = 0;
let violation = false;
function check(condition) {
  if (!condition) throw new Error();
}

const server = createServer(async (req, res) => {
  try {
    check(req.method === 'POST' && req.url.split('?')[0] === '/v1/messages');
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      check(body.length < 1024 * 1024);
    }
    const { messages, stream, model } = JSON.parse(body);
    check(stream && (turn === 2 || requests === turn));
    const text = messages.map(({ role, content }) => [
      role,
      typeof content === 'string'
        ? content
        : content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('\n'),
    ]);
    check(
      text.at(-1)[0] === 'user' && text.at(-1)[1].includes(questions[turn]),
    );
    if (turn === 2) {
      requests++;
      res.writeHead(503).end();
      return;
    }
    if (turn === 1) {
      const first = text.findIndex(
        ([role, value]) => role === 'user' && value.includes(questions[0]),
      );
      check(
        first >= 0 &&
          text
            .slice(first + 1, -1)
            .some(
              ([role, value]) =>
                role === 'assistant' && value.includes(answers[0]),
            ),
      );
    }
    requests++;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    });
    const emit = (type, payload) =>
      res.write(
        'event: ' +
          type +
          '\ndata: ' +
          JSON.stringify({ type, ...payload }) +
          '\n\n',
      );
    emit('message_start', {
      message: {
        id: 'msg_demo_' + turn,
        type: 'message',
        role: 'assistant',
        content: [],
        model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    });
    emit('content_block_start', {
      index: 0,
      content_block: { type: 'text', text: '' },
    });
    emit('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: answers[turn] },
    });
    emit('content_block_stop', { index: 0 });
    emit('message_delta', {
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 3 },
    });
    emit('message_stop', {});
    res.end();
  } catch {
    violation = true;
    res.writeHead(400).end();
  }
});

try {
  check(Object.keys(networkInterfaces()).every((name) => name === 'lo'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp/home',
    TMPDIR: '/tmp/temp',
    XDG_CONFIG_HOME: '/tmp/config',
    XDG_CACHE_HOME: '/tmp/cache',
    XDG_STATE_HOME: '/tmp/state',
    XDG_DATA_HOME: '/tmp/data',
    CI: 'true',
    TERM: 'dumb',
    USER: 'node',
    ANTHROPIC_API_KEY: 'synthetic-only',
    ...(claude
      ? {
          ANTHROPIC_BASE_URL: endpoint,
          CLAUDE_CONFIG_DIR: '/tmp/claude',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        }
      : {
          OPENCODE_DISABLE_AUTOUPDATE: 'true',
          OPENCODE_DISABLE_MODELS_FETCH: 'true',
          OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
          OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
          OPENCODE_CONFIG: '/tmp/config/opencode.json',
        }),
  };
  const cwd = '/tmp/project';
  for (const dir of [
    cwd,
    env.HOME,
    env.TMPDIR,
    env.XDG_CONFIG_HOME,
    env.XDG_CACHE_HOME,
    env.XDG_DATA_HOME,
    env.XDG_STATE_HOME,
    '/tmp/claude',
  ]) {
    mkdirSync(dir, { mode: 0o700 });
  }
  const model = 'claude-sonnet-4-6';
  writeFileSync(
    '/tmp/config/opencode.json',
    JSON.stringify({
      agent: { summary: { disable: true }, title: { disable: true } },
      enabled_providers: ['anthropic'],
      model: 'anthropic/' + model,
      autoupdate: false,
      permission: { '*': 'deny' },
      tools: { '*': false },
      share: 'disabled',
      provider: {
        anthropic: {
          options: { baseURL: endpoint + '/v1', apiKey: 'synthetic-only' },
        },
      },
    }),
  );
  const run = async (args, timeout = 45000) => {
    const command = promisify(execFile)('/tool', args, {
      cwd,
      env,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 2 ** 20,
    });
    command.child.stdin.end();
    return (await command).stdout;
  };
  stage = 'version';
  check((await run(['--version'])).trim().split(' ')[0] === version);
  let id;
  for (; turn < 2; turn++) {
    stage = turn ? 'resume' : 'create';
    const result = await run(
      claude
        ? [
            '-p',
            '--model',
            model,
            '--tools',
            '',
            '--strict-mcp-config',
            '--setting-sources',
            '',
            '--output-format',
            'json',
            ...(id ? ['--resume', id] : []),
            questions[turn],
          ]
        : [
            'run',
            '--format',
            'json',
            '--title',
            'Demo',
            ...(id ? ['--session', id] : []),
            ...questions[turn].split(' '),
          ],
    );
    stage = 'stream';
    check(
      !violation && requests === turn + 1 && result.includes(answers[turn]),
    );
    const native = claude
      ? JSON.parse(result).session_id
      : JSON.parse(result.trim().split('\n')[0]).sessionID;
    check(
      typeof native === 'string' &&
        /^[a-zA-Z0-9_-]+$/.test(native) &&
        (!id || id === native),
    );
    id = native;
    stage = 'history';
    let transcript, file;
    if (claude) {
      const dir = '/tmp/claude/projects/-tmp-project';
      check(
        readdirSync(dir).filter((entry) => entry.endsWith('.jsonl')).length ===
          1,
      );
      file = dir + '/' + id + '.jsonl';
      transcript = readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row))
        .filter((row) => ['user', 'assistant'].includes(row.type))
        .map(({ message: { role, content } }) => [
          role,
          typeof content === 'string'
            ? content
            : content.map((part) => part.text).join(''),
        ]);
    } else {
      const exported = JSON.parse(await run(['export', id]));
      check(exported.info.id === id);
      transcript = exported.messages.map(({ info, parts }) => [
        info.role,
        parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(''),
      ]);
      const db = new DatabaseSync('/tmp/data/opencode/opencode.db', {
        readOnly: true,
      });
      check(db.prepare('SELECT id,version FROM session').all().length === 1);
      check(
        db.prepare('SELECT version FROM session WHERE id=?').get(id).version ===
          version,
      );
      check(
        db
          .prepare(
            'SELECT count(*) AS n FROM message JOIN part ON part.message_id=message.id WHERE part.session_id=?',
          )
          .get(id).n >= transcript.length,
      );
      file = '/tmp/snapshot.db';
      if (observe) await backup(db, file);
      db.close();
    }
    check(transcript.length === 2 * (turn + 1));
    transcript.forEach(([role, text], i) => {
      check(
        role === (i % 2 ? 'assistant' : 'user') &&
          text === (i % 2 ? answers : questions)[i >> 1],
      );
    });
    if (observe) {
      stage = 'observer';
      const snapshot = readFileSync(file);
      check(snapshot.length < 16 * 1024 * 1024);
      console.log(
        JSON.stringify({ id, snapshot: snapshot.toString('base64') }),
      );
      check((await input.next()).value === 'continue');
    }
  }
  stage = 'offline';

  check(!violation && requests === 2);
  const failed = await run(
    claude
      ? [
          '-p',
          '--model',
          model,
          '--tools',
          '',
          '--strict-mcp-config',
          '--setting-sources',
          '',
          questions[2],
        ]
      : ['run', '--format', 'json', '--title', 'Offline', questions[2]],
    15000,
  ).then(
    (out) => out.includes('"type":"error"') && !out.includes('"type":"text"'),
    (error) =>
      error.killed ||
      (error.code > 0 && !error.stdout.includes('"type":"text"')),
  );
  check(failed && requests > 2 && !violation);
  console.log('passed');
  process.exit(0);
} catch {
  console.error('failed ' + stage + (violation ? ' unexpected-request' : ''));
  process.exit(1);
}
