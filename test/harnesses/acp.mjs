import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [mode, log] = process.argv.slice(2);
const send = (payload) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
const session = (sessionId) => ({
  sessionId,
  cwd: '/workspace/demo-project',
  title: 'Demo',
});
const replay = mode === 'replay';
const listing = mode !== 'none';
const first = '11111111-2222-4333-8444-555555555555';

for await (const raw of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(raw);
  appendFileSync(
    log,
    JSON.stringify({
      method,
      cursor: params?.cursor,
      sessionId: params?.sessionId,
    }) + '\n',
  );
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: replay,
          sessionCapabilities: listing ? { list: {} } : {},
        },
      },
    });
  } else if (method === 'session/list' && listing) {
    if (mode === 'disconnect') process.exit(2);
    if (mode === 'timeout') continue;
    send({
      id,
      result:
        params?.cursor === 'next'
          ? { sessions: [session(first), session('s2')] }
          : { sessions: [session(first)], nextCursor: 'next' },
    });
  } else if (
    method === 'session/load' &&
    replay &&
    [first, 's2'].includes(params.sessionId)
  ) {
    for (const [sessionUpdate, text] of [
      ['user_message_chunk', 'Check alpha'],
      ['agent_message_chunk', 'Alpha ready'],
    ]) {
      send({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate, content: { type: 'text', text } },
        },
      });
    }
    send({ id, result: {} });
  } else {
    process.exit(3);
  }
}
