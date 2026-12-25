import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef, type ReactNode } from 'react';

interface VirtualListProps {
  count: number;
  /** Rough height of an item in pixels; each is measured once rendered. */
  estimatedHeight: number;
  renderItem: (index: number) => ReactNode;
  /** Must give the list a height limit and make it scroll. */
  className?: string | undefined;
}

/** A scrolling list that renders only the items in view, for lists that can be very long. */
export function VirtualList({ count, estimatedHeight, renderItem, className }: VirtualListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => estimatedHeight,
    overscan: 6,
  });
  return (
    <div ref={scrollerRef} className={className} style={{ height: virtualizer.getTotalSize() + 1 }}>
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={item.key}
            data-index={item.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${String(item.start)}px)`,
            }}
          >
            {renderItem(item.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
