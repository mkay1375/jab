import {
  defaultRangeExtractor,
  useWindowVirtualizer,
} from '@tanstack/react-virtual';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface LaneRow {
  key: string;
  estimate: number;
  render: () => ReactNode;
}

// All lanes share the page's vertical scroll. Keep each lane's natural height
// in the document so horizontal scrolling and the drag targets stay intact.
export function VirtualLane({
  rows,
  pinned,
}: {
  rows: LaneRow[];
  pinned: ReadonlySet<string>;
}) {
  const root = useRef<HTMLLIElement>(null);
  const [offset, setOffset] = useState(0);
  const [focused, setFocused] = useState<string>();
  useLayoutEffect(() => {
    const element = root.current!;
    const measure = () =>
      setOffset(element.getBoundingClientRect().top + window.scrollY);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [rows]);
  const indices = useMemo(() => {
    if (!pinned.size && !focused) return [];
    return rows.flatMap((row, i) =>
      pinned.has(row.key) || row.key === focused ? [i] : [],
    );
  }, [rows, pinned, focused]);
  const virtual = useWindowVirtualizer({
    count: rows.length,
    getItemKey: useCallback((index: number) => rows[index].key, [rows]),
    estimateSize: (index) => rows[index].estimate,
    scrollMargin: offset,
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
              top: item.start - offset,
            }}
          >
            {row.render()}
          </div>
        );
      })}
    </li>
  );
}
