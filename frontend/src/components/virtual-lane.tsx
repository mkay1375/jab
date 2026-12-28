import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';

export interface LaneRow {
  key: string;
  estimate: number;
  render: () => ReactNode;
}

export function VirtualLane({
  rows,
  pinned,
  collapsed,
}: {
  rows: LaneRow[];
  pinned: ReadonlySet<string>;
  collapsed: boolean;
}) {
  const root = useRef<HTMLLIElement>(null);
  const [focused, setFocused] = useState<string>();
  const indices = useMemo(() => {
    if (!pinned.size && !focused) return [];
    return rows.flatMap((row, i) =>
      pinned.has(row.key) || row.key === focused ? [i] : [],
    );
  }, [rows, pinned, focused]);
  const virtual = useVirtualizer({
    // A hidden column measures zero. Keep pinned editors mounted until it reopens.
    useCachedMeasurements: collapsed,
    count: rows.length,
    getItemKey: useCallback((index: number) => rows[index].key, [rows]),
    estimateSize: (index) => rows[index].estimate,
    getScrollElement: () =>
      root.current?.closest<HTMLElement>('.column-body') ?? null,
    overscan: 5,
    rangeExtractor: (range) => {
      const visible = defaultRangeExtractor(range);
      if (!indices.length) return visible;
      return [...new Set([...indices, ...visible])].sort((a, b) => a - b);
    },
  });
  return (
    <li
      ref={root}
      role="presentation"
      style={{ position: 'relative', height: virtual.getTotalSize() }}
    >
      {virtual.getVirtualItems().map((item) => {
        const row = rows[item.index];
        return (
          <div
            key={item.key}
            ref={virtual.measureElement}
            data-index={item.index}
            onFocusCapture={() => setFocused(row.key)}
            onBlurCapture={() => setFocused(undefined)}
            style={{
              position: 'absolute',
              insetInline: 0,
              top: item.start,
            }}
          >
            {row.render()}
          </div>
        );
      })}
    </li>
  );
}
