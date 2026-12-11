import { describe, expect, it } from 'vitest';
import { computeRibbonPath, isHunkVisible, mapScrollTop } from '../src/webview/lib/diffGeometry';

describe('diffGeometry', () => {
  it('builds a cubic Bezier closed SVG path and expands zero-height gaps to 2px hairlines', () => {
    const modPath = computeRibbonPath({ top: 10, bottom: 50 }, { top: 20, bottom: 80 }, 44);
    expect(modPath).toMatch(/^M 0,10 C 22,10 22,20 44,20 L 44,80 C 22,80 22,50 0,50 Z$/);

    const insPath = computeRibbonPath({ top: 40, bottom: 40 }, { top: 40, bottom: 100 }, 44);
    expect(insPath).toContain('M 0,39');
    expect(insPath).toContain('0,41 Z');
  });

  it('maps scroll positions monotonically piecewise-linearly across unequal hunk heights and clamps bounds', () => {
    const anchors = [
      { leftY: 0, rightY: 0 },
      { leftY: 100, rightY: 100 },
      { leftY: 120, rightY: 320 },
      { leftY: 400, rightY: 600 },
    ];
    expect(mapScrollTop(-20, anchors, 'leftToRight', 500)).toBe(0);
    expect(mapScrollTop(110, anchors, 'leftToRight', 500)).toBe(210);
    expect(mapScrollTop(210, anchors, 'rightToLeft', 400)).toBe(110);
    expect(mapScrollTop(999, anchors, 'leftToRight', 500)).toBe(500);
  });

  it('culls off-screen hunks cleanly', () => {
    expect(isHunkVisible({ top: -200, bottom: -100 }, { top: -180, bottom: -90 }, 600, 40)).toBe(false);
    expect(isHunkVisible({ top: -10, bottom: 40 }, { top: 5, bottom: 50 }, 600, 40)).toBe(true);
  });
});
