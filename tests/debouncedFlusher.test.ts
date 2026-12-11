import { describe, expect, it, vi } from 'vitest';
import { createDebouncedFlusher } from '../src/webview/lib/debouncedFlusher';

describe('createDebouncedFlusher', () => {
  it('flushes pending value synchronously and cancels timer so callback fires only once', () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const flusher = createDebouncedFlusher<string>((val) => calls.push(val), 80);

    flusher.schedule('first');
    flusher.schedule('latest');
    expect(calls).toEqual([]);

    flusher.flush();
    expect(calls).toEqual(['latest']);

    vi.advanceTimersByTime(200);
    expect(calls).toEqual(['latest']);
    vi.useRealTimers();
  });
});
