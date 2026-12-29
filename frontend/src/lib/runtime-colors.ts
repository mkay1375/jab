// The edge tint and the four Aurora layers share the same elapsed-time stops.
const stops = [
  [10, 'blue', [184, 197, 212, 244]],
  [30, 'aqua', [60, 120, 180, 240]],
  [45, 'gold', [58, 51, 44, 24]],
  [60, 'orange', [44, 34, 26, 5]],
  [90, 'red', [24, 10, -3, -21]],
] as const;

export function runtimeColors(elapsedMs: number) {
  const minutes = Math.min(90, Math.max(0, elapsedMs / 60_000));
  const index = Math.max(
    1,
    stops.findIndex(([end]) => minutes <= end),
  );
  const [start, a, from] = stops[index - 1];
  const [end, b, to] = stops[index];
  const amount = Math.max(0, (minutes - start) / (end - start));

  return {
    fraction: minutes / 90,
    edge: `color-mix(in srgb, var(--edge-${a}), var(--edge-${b}) ${amount * 100}%)`,
    // Interpolate hues before converting to RGB to keep the middle of the
    // turquoise-to-gold transition saturated.
    hues: from.map((hue, i) => hue + (to[i] - hue) * amount),
  };
}

export function auroraPalette(hues: number[]) {
  const palette = new Float32Array(12);
  hues.forEach((hue, i) => {
    for (let channel = 0; channel < 3; channel++) {
      const distance = Math.abs(((hue / 60 + 6 - channel * 2) % 6) - 3);
      palette[i * 3 + channel] = Math.max(0, Math.min(1, distance - 1));
    }
  });
  return palette;
}
