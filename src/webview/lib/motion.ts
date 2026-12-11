function wantsLessMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smooth, unless the system asks for less motion */
export function scrollBehavior(): ScrollBehavior {
  return wantsLessMotion() ? 'auto' : 'smooth';
}

const GLIDE_MS = 180;

/**
 * Glides to a scroll position, then calls `done`. Far targets are reached at once, because code
 * that rushes past helps nobody. Sets absolute positions, so panes that follow each other's
 * scrolling cannot pull it off course as they would a native smooth scroll.
 */
export function glideTo(el: HTMLElement, target: number, done: () => void): () => void {
  const from = el.scrollTop;
  if (wantsLessMotion() || Math.abs(target - from) > el.clientHeight * 3) {
    done();
    return () => undefined;
  }
  let frame = 0;
  const start = performance.now();
  const cancel = () => {
    cancelAnimationFrame(frame);
    el.removeEventListener('wheel', cancel);
  };
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / GLIDE_MS));
    if (t === 1) {
      cancel();
      done();
      return;
    }
    el.scrollTop = from + (target - from) * (1 - (1 - t) ** 3);
    frame = requestAnimationFrame(step);
  };
  el.addEventListener('wheel', cancel, { passive: true });
  frame = requestAnimationFrame(step);
  return cancel;
}
