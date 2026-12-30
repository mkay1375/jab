import assert from 'node:assert/strict';
import test from 'node:test';
import config from '../src-tauri/tauri.conf.json' with { type: 'json' };
import { createCardClickPreference, taskClickActions } from '../public/card-click.js';

function storage(value = null) {
  return {
    value,
    getItem(key) { assert.equal(key, 'jab-card-click'); return this.value; },
    setItem(key, next) { assert.equal(key, 'jab-card-click'); this.value = next; },
  };
}
const linked = { kind: 'chat', task: { openUrl: 'codex://threads/demo-thread' } };

test('the main macOS window forwards the activating click to the board', () => {
  const main = config.app.windows.find((window) => window.label === 'main');
  assert.equal(main.acceptFirstMouse, true);
});

test('card clicks default to Codex, restore the saved choice, and replace invalid stored values with the default', () => {
  for (const value of [null, '', 'unknown', 'null', '{}']) {
    assert.equal(createCardClickPreference(() => storage(value)).value, 'codex');
  }
  const saved = storage();
  const preference = createCardClickPreference(() => saved);
  preference.save('details');
  assert.equal(preference.value, 'details');
  assert.equal(createCardClickPreference(() => saved).value, 'details');
  preference.save('codex');
  assert.equal(createCardClickPreference(() => saved).value, 'codex');
});

test('the task icon provides the alternate action and tasks without linked chats always open details', () => {
  assert.deepEqual(taskClickActions(linked, 'codex'), { primary: 'codex', alternate: 'details' });
  assert.deepEqual(taskClickActions(linked, 'details'), { primary: 'details', alternate: 'codex' });
  assert.deepEqual(taskClickActions(linked, 'unknown'), { primary: 'codex', alternate: 'details' });
  for (const preference of ['details', 'codex']) {
    assert.deepEqual(taskClickActions({ kind: 'chat', task: {} }, preference), { primary: 'details', alternate: null });
  }
});

test('unavailable storage leaves Codex as the default and a failed save keeps the previous choice', () => {
  const unavailable = createCardClickPreference(() => { throw new Error('Storage disabled'); });
  assert.equal(unavailable.value, 'codex');
  assert.throws(() => unavailable.save('details'), /Storage disabled/);
  assert.equal(unavailable.value, 'codex');
  const saved = storage('details');
  const preference = createCardClickPreference(() => saved);
  saved.setItem = () => { throw new Error('Quota exceeded'); };
  assert.throws(() => preference.save('codex'), /Quota exceeded/);
  assert.equal(preference.value, 'details');
});

test('native chat shortcuts use the saved preference only for linked agent tasks', () => {
  for (const harness of ['claude', 'cursor', 'opencode', 'jsonl', 'acp']) {
    const task = { id: 'one', harness, openUrl: 'jab-agent:one' };
    const entry = { kind: 'chat', task };
    if (['jsonl', 'acp'].includes(harness)) {
      assert.deepEqual(taskClickActions(entry, 'codex'), { primary: 'details', alternate: null });
    } else {
      assert.deepEqual(taskClickActions(entry, 'codex'), { primary: 'codex', alternate: 'details' });
      assert.deepEqual(taskClickActions(entry, 'details'), { primary: 'details', alternate: 'codex' });
    }
    for (task.openUrl of ['jab-agent:other', 'codex://threads/demo', null]) {
      assert.deepEqual(taskClickActions(entry, 'codex'), { primary: 'details', alternate: null });
    }
  }
});
