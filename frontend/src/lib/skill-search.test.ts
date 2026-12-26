import { expect, it } from 'vitest';
import { searchSkills } from './skill-search.ts';

function skill(name: string, description = '') {
  return { name, description, path: '/workspace/skills/' + name };
}

it('ranks names ahead of description hits as the query becomes more specific', () => {
  const options = [
    skill('publish', 'Preview the release'),
    skill('preview'),
    skill('design-review'),
    skill('review-diff'),
    skill('review'),
  ];
  const names = (query: string) =>
    searchSkills(options, query).map((option) => option.name);

  expect(names('REV')).toEqual([
    'review-diff',
    'review',
    'design-review',
    'preview',
    'publish',
  ]);
  expect(names('review')[0]).toBe('review');
  expect(names('rvw').slice(0, 2)).toEqual(['review-diff', 'review']);
  expect(names('release')).toEqual(['publish']);
  expect(names('')).toEqual(options.map((option) => option.name));
});

it('matches initials and skipped letters in order, only in names', () => {
  const options = [
    skill('deploy', 'Write the docs'),
    skill('review-tools'),
    skill('write-tests'),
    skill('test-new'),
  ];
  expect(searchSkills(options, 'wt')).toEqual([options[2], options[1]]);
  expect(searchSkills(options, 'wrtst')).toEqual([options[2]]);
  expect(searchSkills(options, 'writetests')).toEqual([options[2]]);
  expect(searchSkills(options, 'write_t')).toEqual([options[2]]);
  expect(searchSkills(options, 'zz')).toEqual([]);
});

it('preserves discovery order and paths for duplicate names', () => {
  const project = skill('résumé-builder');
  const personal = { ...project, path: '/other/skills/résumé-builder' };
  const options = [skill('unrelated'), project, personal];
  expect(searchSkills(options, 'RÉB')).toEqual([project, personal]);
  expect(searchSkills(options, '')).toEqual([
    skill('unrelated'),
    project,
    personal,
  ]);
});
