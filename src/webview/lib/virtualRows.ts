import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

interface View {
  rowHeight: number;
  scrollTop: number;
  viewHeight: number;
}

/** The rows [first, last) that are in view, with some more on both sides */
export function visibleRange({
  count,
  rowHeight,
  scrollTop,
  viewHeight,
  margin,
}: View & { count: number; margin: number }): [number, number] {
  const top = Math.max(0, Math.min(scrollTop, count * rowHeight - viewHeight));
  return [
    Math.max(0, Math.floor(top / rowHeight) - margin),
    Math.min(count, Math.floor((top + viewHeight) / rowHeight) + 1 + margin),
  ];
}

/** The nearest scroll position that shows the whole row */
export function scrollTopFor({ index, rowHeight, scrollTop, viewHeight }: View & { index: number }) {
  const top = index * rowHeight;
  if (top < scrollTop) {
    return top;
  }
  return Math.max(scrollTop, top + rowHeight - viewHeight);
}

const MARGIN_ROWS = 15;

/**
 * Tells which rows of a long list of equally high rows to draw, following its scroll position. The
 * returned function brings a row into view without waiting for the scroll event.
 */
export function useVisibleRange(
  scrollRef: RefObject<HTMLElement>,
  count: number,
  rowHeight: number,
): { first: number; last: number; reveal: (index: number) => void } {
  const [range, setRange] = useState<[number, number]>([0, Math.min(count, 60)]);

  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const next = visibleRange({
      count,
      rowHeight,
      scrollTop: el.scrollTop,
      viewHeight: el.clientHeight,
      margin: MARGIN_ROWS,
    });
    setRange((prev) => (prev[0] === next[0] && prev[1] === next[1] ? prev : next));
  }, [scrollRef, count, rowHeight]);

  useLayoutEffect(update, [update]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    el.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [scrollRef, update]);

  const reveal = (index: number) => {
    const el = scrollRef.current;
    if (el) {
      const padding = parseFloat(getComputedStyle(el).paddingTop);
      el.scrollTop = scrollTopFor({
        index,
        rowHeight,
        scrollTop: el.scrollTop,
        viewHeight: el.clientHeight - 2 * padding,
      });
      update();
    }
  };

  return { first: Math.min(range[0], count), last: Math.min(range[1], count), reveal };
}
