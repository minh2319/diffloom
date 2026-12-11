export interface DebouncedFlusher<T> {
  schedule(value: T): void;
  flush(): void;
  cancel(): void;
  isPending(): boolean;
}

export function createDebouncedFlusher<T>(
  callback: (value: T) => void,
  delayMs: number,
): DebouncedFlusher<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hasPending = false;
  let pendingValue: T | undefined;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    hasPending = false;
    pendingValue = undefined;
  };

  const flush = () => {
    if (!hasPending) {
      return;
    }
    const val = pendingValue as T;
    cancel();
    callback(val);
  };

  const schedule = (value: T) => {
    pendingValue = value;
    hasPending = true;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      flush();
    }, delayMs);
  };

  return {
    schedule,
    flush,
    cancel,
    isPending: () => hasPending,
  };
}
