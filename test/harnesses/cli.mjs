import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';

const image =
  'node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202';
const pins = {
  claude: {
    pkg: '@anthropic-ai/claude-code-linux-arm64',
    version: '2.1.331',
    member: 'package/claude',
    archive:
      'zy+OOB7i1J7rCjNoPB2ZBD7EAtT0Eus1wH+toklZGL2XpwHyw+POGUGOpEBBE6xe5EkAYWXzFSTQ3uD8UtWlRg==',
    binary: '3e5afea76cf6ed53f42076d8b175c4ee3d9ab34cd9b90452da115d21ad0d5d31',
  },
  opencode: {
    pkg: 'opencode-linux-arm64',
    version: '1.19.6',
    member: 'package/bin/opencode',
    archive:
      'WnlZe6BgxKMeauniWrfiKNSq2tkz4FGwAdsBMeN5WPwsxURVu6Qm2eQuv1SvmJYGEmNKxyVfX3m1worvcP+c9Q==',
    binary: '0dc19cfbfaa07fbde5a8b574aab2319e898e2215a138618d7a7bd41ae7dee567',
  },
};
const {
  values: { only, executable, observer, provision },
} = parseArgs({
  options: {
    only: { type: 'string' },
    executable: { type: 'string' },
    observer: { type: 'string' },
    provision: { type: 'boolean' },
  },
});
if (only === 'cursor') {
  console.error(
    'Cursor SKIP: no pinned isolated signed-out transcript interface. No login or model request attempted.',
  );
  process.exit(2);
}
if (
  !Object.hasOwn(pins, only) ||
  !!executable === !!provision ||
  (executable && !isAbsolute(executable)) ||
  (observer !== undefined && !isAbsolute(observer))
) {
  console.error(
    'Specify --only claude|opencode and either --provision or --executable /absolute/linux-arm64-binary [--observer /absolute/observer]',
  );
  process.exit(2);
}
const pin = pins[only];
const label =
  'Linux arm64 ' +
  only +
  ' ' +
  pin.version +
  (observer ? ' CLI + observer' : ' CLI only');
const root = mkdtempSync(join(tmpdir(), 'jab-cli-'));
const name = 'jab-cli-' + randomUUID();
const binary = join(root, 'tool');
let phase = 'provision';
let running = false;
let child;
let timeout;
function docker(...args) {
  return execFileSync('docker', args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 120000,
    maxBuffer: 1024 * 1024,
  })
    .toString()
    .trim();
}
function cleanup() {
  clearTimeout(timeout);
  if (running) {
    child?.kill('SIGKILL');
    try {
      docker('rm', '-f', name);
    } catch {
      /* --rm may have removed it */
    }
    if (docker('ps', '-aq', '--filter', 'name=^/' + name + '$'))
      throw new Error();
    running = false;
  }
}
function abort() {
  try {
    cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.error(label + ' interrupted');
  process.exit(1);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, abort);

function provisionTool() {
  const archive = join(root, 'package.tgz');
  const url =
    'https://registry.npmjs.org/' +
    pin.pkg +
    '/-/' +
    pin.pkg.split('/').at(-1) +
    '-' +
    pin.version +
    '.tgz';
  const options = {
    cwd: root,
    env: { PATH: '/usr/bin:/bin', HOME: root },
    timeout: 300000,
    stdio: 'ignore',
  };
  execFileSync(
    'curl',
    ['-q', '-fsS', '--max-filesize', '268435456', url, '-o', archive],
    options,
  );
  if (
    createHash('sha512').update(readFileSync(archive)).digest('base64') !==
    pin.archive
  )
    throw new Error();
  execFileSync('tar', ['-xzf', archive, pin.member], options);
  copyFileSync(join(root, pin.member), binary);
  docker('pull', '--platform', 'linux/arm64', image);
}

const profile = join(root, 'profile');
const board = join(root, 'board');
let count = 0;
function observe(raw) {
  phase = 'observer';
  const { id, snapshot } = JSON.parse(raw);
  if (!observer || count >= 2 || !/^[a-zA-Z0-9_-]+$/.test(id))
    throw new Error();
  const file =
    only === 'claude'
      ? join(profile, 'projects/-tmp-project', id + '.jsonl')
      : join(profile, 'opencode.db');
  writeFileSync(file, Buffer.from(snapshot, 'base64'), { mode: 0o600 });
  const dir = (part) => join(root, part);
  execFileSync(
    observer,
    [only, count++ ? 'second' : 'first', profile, board, id],
    {
      timeout: 45000,
      killSignal: 'SIGKILL',
      cwd: dir('project'),
      stdio: 'ignore',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: dir('home'),
        USERPROFILE: dir('home'),
        TMPDIR: dir('tmp'),
        XDG_DATA_HOME: dir('data'),
        XDG_CONFIG_HOME: dir('config'),
        XDG_CACHE_HOME: dir('cache'),
        XDG_STATE_HOME: dir('state'),
      },
    },
  );
  phase = 'resume';
  child.stdin.write('continue\n');
}

try {
  if (provision) provisionTool();
  else copyFileSync(executable, binary);
  phase = 'executable checksum';
  if (
    createHash('sha256').update(readFileSync(binary)).digest('hex') !==
    pin.binary
  )
    throw new Error();
  chmodSync(binary, 0o555);
  phase = 'Docker isolation';
  docker('image', 'inspect', image);
  for (const dir of [
    'profile/projects/-tmp-project',
    'board',
    'home',
    'project',
    'tmp',
    'data',
    'config',
    'cache',
    'state',
  ]) {
    mkdirSync(join(root, dir), { mode: 0o700, recursive: true });
  }
  const script = join(root, 'inside.mjs');
  copyFileSync(new URL('./inside.mjs', import.meta.url), script);
  chmodSync(script, 0o444);
  running = true;
  child = spawn('docker', [
    'run',
    '--rm',
    '--init',
    '-i',
    '--name',
    name,
    '--platform',
    'linux/arm64',
    '--pull=never',
    '--network',
    'none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,exec,size=512m',
    '--user',
    '1000:1000',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '256',
    '--memory',
    '2g',
    '--log-driver',
    'none',
    '-v',
    binary + ':/tool:ro',
    '-v',
    script + ':/inside.mjs:ro',
    image,
    'node',
    '/inside.mjs',
    only,
    pin.version,
    ...(observer ? ['observe'] : []),
  ]);
  timeout = setTimeout(abort, 240000);
  let output = '';
  let error = '';
  child.stdin.on('error', () => {});
  child.stderr.on('data', (data) => {
    if (error.length < 256) error += data;
  });
  const closed = once(child, 'close');
  for await (const chunk of child.stdout) {
    output += chunk;
    if (output.length > 24 * 1024 * 1024) throw new Error();
    if (output.startsWith('{') && output.endsWith('\n')) {
      observe(output);
      output = '';
    }
  }
  const [code] = await closed;
  if (/^failed [a-z]+( unexpected-request)?\n$/.test(error))
    phase = error.trim();
  if (code !== 0 || output !== 'passed\n' || count !== (observer ? 2 : 0))
    throw new Error();
  phase = 'cleanup';
  cleanup();
  rmSync(root, { recursive: true, force: true });
  if (existsSync(root)) throw new Error();
  console.log(
    label +
      ' PASS create, resume, prior context, four messages, unavailable endpoint, cleanup',
  );
} catch {
  console.error(label + ' FAIL ' + phase);
  process.exitCode = 1;
} finally {
  try {
    cleanup();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
