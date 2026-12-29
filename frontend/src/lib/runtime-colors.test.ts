import { expect, it } from 'vitest';
import { auroraPalette, runtimeColors } from './runtime-colors.ts';

const minute = 60_000;

it('starts blue, holds the first hue for ten minutes and stops changing at 90 minutes', () => {
  expect(runtimeColors(-minute)).toEqual(runtimeColors(0));
  expect(runtimeColors(0).hues).toEqual(runtimeColors(10 * minute).hues);
  expect(runtimeColors(120 * minute)).toEqual(runtimeColors(90 * minute));
  expect(runtimeColors(90 * minute).hues).toEqual([24, 10, -3, -21]);
});

it('interpolates each Aurora hue through turquoise and gold', () => {
  const turquoise = runtimeColors(30 * minute).hues;
  expect([...auroraPalette(turquoise)]).toEqual([
    1, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1,
  ]);
  expect(runtimeColors(37.5 * minute).hues).toEqual([59, 85.5, 112, 132]);
  expect(runtimeColors(45 * minute).hues).toEqual([58, 51, 44, 24]);
});
