/**
 * The same for every way to write one path. Windows and macOS do not tell capitals apart, and
 * macOS may keep the accents of a name as separate characters, while Git puts them together.
 */
export function pathKey(path: string, platform: string): string {
  const whole = path.normalize('NFC');
  return platform === 'win32' || platform === 'darwin' ? whole.toLowerCase() : whole;
}
