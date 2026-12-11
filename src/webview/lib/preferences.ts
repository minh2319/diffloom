import type { Preferences } from '../../shared/protocol';

const VALID: { [K in keyof Required<Preferences>]: (value: unknown) => boolean } = {
  themePreference: (v) => v === 'auto' || v === 'dark' || v === 'light',
  codeFontSize: (v) => typeof v === 'number' && v >= 11 && v <= 18,
  viewMode: (v) => v === 'sideBySide' || v === 'unified',
  whitespaceMode: (v) => v === 'none' || v === 'trim' || v === 'all',
  flatMode: (v) => typeof v === 'boolean',
  collapseUnchanged: (v) => typeof v === 'boolean',
};
const KEYS = Object.keys(VALID) as Array<keyof Preferences>;

/** Stored preferences may come from another version, so anything unexpected is dropped. */
export function readPreferences(stored: unknown): Preferences {
  const source = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>;
  return Object.fromEntries(KEYS.filter((k) => VALID[k](source[k])).map((k) => [k, source[k]]));
}

/** The preferences that differ between two states, or null */
export function changedPreferences(next: Preferences, previous: Preferences): Preferences | null {
  const changed = KEYS.filter((k) => next[k] !== previous[k]);
  return changed.length > 0 ? Object.fromEntries(changed.map((k) => [k, next[k]])) : null;
}
