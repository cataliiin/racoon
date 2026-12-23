const mac = navigator.platform.startsWith('Mac');

/** The letter pressed together with Alt, as in the editor; on macOS with Control and Option. */
export function altLetter(event: KeyboardEvent, shift = false): string | null {
  // AltGr, which types characters, also reports Control.
  if (!event.altKey || event.metaKey || event.shiftKey !== shift || event.ctrlKey !== mac || event.isComposing) return null;
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase();
  return /^Key([A-Z])$/.exec(event.code)?.[1]?.toLowerCase() ?? null;
}

export function altKey(letter: string): string {
  return mac ? `⌃⌥${letter.replace('Shift+', '⇧')}` : `Alt+${letter}`;
}

export const FINISH_KEY = mac ? '⌥⏎' : 'Alt+Enter';
export const WRITE_KEY = mac ? '⌘S' : 'Ctrl+S';
