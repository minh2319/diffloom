/** With 'files' only working files changed, so commits, branches and stashes are still the same */
export type RefreshScope = 'files' | 'all';

export interface Refresher {
  request: (scope: RefreshScope, immediate: boolean) => void;
  dispose: () => void;
}

/** A build that keeps writing files must not hold back the refresh forever */
const MAX_WAIT_FACTOR = 10;

/** Turns a burst of requests into one refresh that covers all of them */
export function createRefresher(run: (scope: RefreshScope) => void, quietMs = 120): Refresher {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waiting: RefreshScope | null = null;
  let waitingSince = 0;

  const stopTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const flush = () => {
    stopTimer();
    const scope = waiting;
    waiting = null;
    if (scope) {
      run(scope);
    }
  };

  return {
    request: (scope, immediate) => {
      if (waiting === null) {
        waitingSince = Date.now();
      }
      waiting = waiting === 'all' ? 'all' : scope;
      if (immediate) {
        flush();
        return;
      }
      stopTimer();
      const left = waitingSince + quietMs * MAX_WAIT_FACTOR - Date.now();
      timer = setTimeout(flush, Math.max(0, Math.min(quietMs, left)));
    },
    dispose: () => {
      stopTimer();
      waiting = null;
    },
  };
}
