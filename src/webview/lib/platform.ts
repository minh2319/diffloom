const PLATFORM = typeof navigator === 'undefined' ? '' : navigator.platform;

const isMac = (platform: string) => /mac|iphone|ipad/i.test(platform);

/** "Mod+Shift+Enter" as this system writes it: ⇧⌘Enter or Ctrl+Shift+Enter */
export function describeShortcut(keys: string, platform = PLATFORM): string {
  if (!isMac(platform)) {
    return keys.replace('Mod', 'Ctrl');
  }
  const parts = keys.split('+');
  return `${parts.includes('Shift') ? '⇧' : ''}${parts.includes('Mod') ? '⌘' : ''}${parts.at(-1)}`;
}

export function fileManagerLabel(platform = PLATFORM): string {
  if (isMac(platform)) {
    return 'Reveal in Finder';
  }
  return /win/i.test(platform) ? 'Reveal in File Explorer' : 'Open Containing Folder';
}
