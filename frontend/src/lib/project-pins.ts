import type { ProjectIdentity } from './projects.ts';

export type Pins = Map<string, ProjectIdentity>;

export function parsePins(value: string | null) {
  const pins: Pins = new Map();
  try {
    const saved: unknown = JSON.parse(value ?? '[]');
    if (Array.isArray(saved)) {
      for (const id of saved) {
        if (
          Array.isArray(id) &&
          id.length === 3 &&
          id.every((part) => typeof part === 'string')
        )
          pins.set(JSON.stringify(id), id as ProjectIdentity);
      }
    }
  } catch {
    // An unreadable preference should not prevent opening recent projects.
  }
  return pins;
}

// Reorder only visible pins. Keep filtered or unavailable instances in their slots.
export function reorderPins(
  pins: Pins,
  visible: string[],
  from: number,
  to: number,
) {
  const ordered = [...visible];
  const [moved] = ordered.splice(from, 1);
  ordered.splice(to, 0, moved);
  const included = new Set(visible);
  let index = 0;
  const next: Pins = new Map();
  for (const key of pins.keys()) {
    const target = included.has(key) ? ordered[index++] : key;
    next.set(target, pins.get(target)!);
  }
  return next;
}
