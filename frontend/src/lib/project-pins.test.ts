import { expect, it } from 'vitest';
import { parsePins, reorderPins } from './project-pins.ts';

it('keeps hidden pins when reordering the same folder across profiles', () => {
  const work = ['work', 'local', '/workspace/demo'];
  const remote = ['work', 'wsl:Demo', '/workspace/demo'];
  const personal = ['personal', 'local', '/workspace/demo'];
  const pins = parsePins(JSON.stringify([work, remote, personal, work]));
  const next = reorderPins(
    pins,
    [JSON.stringify(work), JSON.stringify(personal)],
    1,
    0,
  );
  expect([...next.values()]).toEqual([personal, remote, work]);
  expect([...pins.values()]).toEqual([work, remote, personal]);
});

it('ignores malformed preferences and preserves valid entries', () => {
  expect(parsePins('invalid').size).toBe(0);
  const valid = ['demo', 'local', '/workspace/demo'];
  expect([
    ...parsePins(JSON.stringify([null, 'bad', [1, 2, 3], [], valid])).values(),
  ]).toEqual([valid]);
});
