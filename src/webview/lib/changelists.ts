import type { Changelist, FileChange } from '../../shared/protocol';

/**
 * Files that are in no list are shown under this name, so no list may have it. The stored data only
 * has an entry with it to keep files apart from another active list, or to keep a message.
 */
export const DEFAULT_CHANGELIST = 'Changes';

export function readChangelists(stored: unknown): Changelist[] {
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored.flatMap((item: Partial<Changelist> | null) =>
    typeof item?.name === 'string' && item.name && Array.isArray(item.paths)
      ? [
          {
            name: item.name,
            paths: item.paths.filter((p) => typeof p === 'string'),
            ...(item.active === true ? { active: true } : {}),
            ...(typeof item.message === 'string' ? { message: item.message } : {}),
          },
        ]
      : [],
  );
}

/** The lists the user made */
export function namedChangelists(lists: Changelist[]): Changelist[] {
  return lists.filter((l) => l.name !== DEFAULT_CHANGELIST);
}

/** The list that gets new changes, or null for the default one */
export function activeChangelist(lists: Changelist[]): string | null {
  return lists.find((l) => l.active)?.name ?? null;
}

/** Moves files to the named list, which is added if needed, or with null back to the default one */
export function moveToChangelist(
  lists: Changelist[],
  paths: string[],
  target: string | null,
): Changelist[] {
  const moved = new Set(paths);
  const next = lists.map((l) => ({ ...l, paths: l.paths.filter((p) => !moved.has(p)) }));
  if (target === null && activeChangelist(lists) === null) {
    return next;
  }
  const name = target ?? DEFAULT_CHANGELIST;
  const existing = next.find((l) => l.name === name);
  if (existing) {
    existing.paths.push(...moved);
    return next;
  }
  return [...next, { name, paths: [...moved] }];
}

/** Tells the list of a file, or null for the default one */
export function changelistLookup(lists: Changelist[]): (file: FileChange) => string | null {
  const byPath = new Map(lists.flatMap((l) => l.paths.map((p) => [p, l.name] as const)));
  const active = activeChangelist(lists);
  return (file) => {
    const name = byPath.get(file.path) ?? (file.origPath ? byPath.get(file.origPath) : undefined);
    if (name === undefined) {
      return file.stageState === 'untracked' ? null : active;
    }
    return name === DEFAULT_CHANGELIST ? null : name;
  };
}

/** New changes go to the named list from now on. What has already changed stays where it is. */
export function setActiveChangelist(
  lists: Changelist[],
  name: string | null,
  files: FileChange[],
): Changelist[] {
  const listOf = changelistLookup(lists);
  let next = lists.map(({ active: _active, ...l }) => (l.name === name ? { ...l, active: true } : l));
  for (const list of [null, ...namedChangelists(lists).map((l) => l.name)]) {
    const paths = files.filter((f) => f.stageState !== 'untracked' && listOf(f) === list);
    next = moveToChangelist(next, paths.map((f) => f.path), list);
  }
  return name === null ? dropDefaultPaths(next) : next;
}

/** Without another active list, files belong to the default one by being in no list */
function dropDefaultPaths(lists: Changelist[]): Changelist[] {
  return lists.flatMap((l) => {
    if (l.name !== DEFAULT_CHANGELIST) {
      return [l];
    }
    return l.message ? [{ ...l, paths: [] }] : [];
  });
}

/** Deletes a list; its files go to the default one */
export function removeChangelist(lists: Changelist[], name: string): Changelist[] {
  const list = lists.find((l) => l.name === name);
  const next = moveToChangelist(lists, list?.paths ?? [], null).filter((l) => l.name !== name);
  return list?.active ? dropDefaultPaths(next) : next;
}

/** Stores the message of a list, which is the default one with null; an empty one is dropped */
export function withChangelistMessage(
  lists: Changelist[],
  name: string | null,
  message: string,
): Changelist[] {
  const key = name ?? DEFAULT_CHANGELIST;
  const next = lists.map(({ message: old, ...l }) => {
    const text = l.name === key ? message : (old ?? '');
    return text.trim() ? { ...l, message: text } : l;
  });
  return message.trim() && name === null && !next.some((l) => l.name === key)
    ? [...next, { name: key, paths: [], message }]
    : next;
}

export function changelistMessage(lists: Changelist[], name: string | null): string {
  return lists.find((l) => l.name === (name ?? DEFAULT_CHANGELIST))?.message ?? '';
}

export function isFreeName(lists: Changelist[], name: string, except?: string): boolean {
  const key = name.trim().toLowerCase();
  return (
    key !== '' &&
    key !== DEFAULT_CHANGELIST.toLowerCase() &&
    lists.every((l) => l.name === except || l.name.toLowerCase() !== key)
  );
}
