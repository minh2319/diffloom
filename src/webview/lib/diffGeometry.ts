export interface LineSpanBox {
  top: number;
  bottom: number;
}

export interface ScrollAnchor {
  leftY: number;
  rightY: number;
}

function ensureVisibleHeight(box: LineSpanBox): LineSpanBox {
  if (box.bottom - box.top < 2) {
    const mid = (box.top + box.bottom) / 2;
    return { top: mid - 1, bottom: mid + 1 };
  }
  return box;
}

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function computeRibbonPath(
  leftRaw: LineSpanBox,
  rightRaw: LineSpanBox,
  bridgeWidth: number,
): string {
  const left = ensureVisibleHeight(leftRaw);
  const right = ensureVisibleHeight(rightRaw);
  const midX = bridgeWidth / 2;

  return (
    `M 0,${fmt(left.top)} ` +
    `C ${fmt(midX)},${fmt(left.top)} ${fmt(midX)},${fmt(right.top)} ${fmt(bridgeWidth)},${fmt(right.top)} ` +
    `L ${fmt(bridgeWidth)},${fmt(right.bottom)} ` +
    `C ${fmt(midX)},${fmt(right.bottom)} ${fmt(midX)},${fmt(left.bottom)} 0,${fmt(left.bottom)} Z`
  );
}

export function mapScrollTop(
  sourceScrollTop: number,
  anchors: ScrollAnchor[],
  direction: 'leftToRight' | 'rightToLeft',
  maxTargetScroll: number,
): number {
  const clamp = (v: number): number => Math.max(0, Math.min(Math.max(0, maxTargetScroll), v));

  if (sourceScrollTop <= 0 || anchors.length === 0) {
    return clamp(sourceScrollTop);
  }

  const getSrc = (a: ScrollAnchor): number => (direction === 'leftToRight' ? a.leftY : a.rightY);
  const getDst = (a: ScrollAnchor): number => (direction === 'leftToRight' ? a.rightY : a.leftY);

  if (anchors.length === 1) {
    return clamp(sourceScrollTop + (getDst(anchors[0]) - getSrc(anchors[0])));
  }

  if (sourceScrollTop <= getSrc(anchors[0])) {
    return clamp(getDst(anchors[0]) - (getSrc(anchors[0]) - sourceScrollTop));
  }

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const s0 = getSrc(a);
    const s1 = getSrc(b);
    const d0 = getDst(a);
    const d1 = getDst(b);

    if (sourceScrollTop <= s1) {
      if (s1 === s0) {
        return clamp(d0);
      }
      const t = (sourceScrollTop - s0) / (s1 - s0);
      return clamp(d0 + t * (d1 - d0));
    }
  }

  const last = anchors[anchors.length - 1];
  return clamp(getDst(last) + (sourceScrollTop - getSrc(last)));
}

export function isHunkVisible(
  left: LineSpanBox,
  right: LineSpanBox,
  viewportHeight: number,
  overscan = 40,
): boolean {
  const minY = Math.min(left.top, right.top);
  const maxY = Math.max(left.bottom, right.bottom);
  return maxY >= -overscan && minY <= viewportHeight + overscan;
}
