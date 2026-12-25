/** Finds out which keys VS Code uses for our commands; extensions cannot ask it. */

export interface Keybinding {
  readonly command: string;
  readonly key: string;
  readonly mac?: string;
}

const MODIFIERS = ['ctrl', 'shift', 'alt', 'cmd', 'meta', 'win'];

/** One way to write a combination, whatever the order of its modifiers. */
function normal(key: string): string {
  return key.trim().toLowerCase().split(/\s+/).map((chord) => {
    // The last key may be a plus sign.
    const parts = chord.split(/\+(?=.)/);
    const last = parts.pop()!;
    return [...parts.sort(), last].join('+');
  }).join(' ');
}

/** Reads JSON with comments and trailing commas, as VS Code allows in its files. */
export function parseLooseJson(text: string): unknown {
  const plain = text.replace(/^\uFEFF/, '')
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[^]*?\*\//g, (_, quoted?: string) => quoted ?? '')
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[\]}])/g, (_, quoted?: string) => quoted ?? '');
  return plain.trim() === '' ? [] : JSON.parse(plain);
}

/** The keys of each command, once the user's own file is applied on top of the defaults. */
export function effectiveKeys(defaults: readonly Keybinding[], user: unknown, mac: boolean): Map<string, string> {
  const keys = new Map<string, string[]>();
  const add = (command: string, key: string) => keys.set(command, [...(keys.get(command) ?? []), key]);
  for (const item of defaults) add(item.command, (mac && item.mac) || item.key);
  for (const item of Array.isArray(user) ? (user as Partial<Keybinding>[]) : []) {
    if (typeof item?.command !== 'string') continue;
    const { command, key } = item;
    if (command.startsWith('-')) {
      const name = command.slice(1);
      // Without a key, all of them go.
      const left = key ? (keys.get(name) ?? []).filter((other) => normal(other) !== normal(key)) : [];
      keys.set(name, left);
    } else if (typeof key === 'string' && key.trim() !== '') add(command, key);
  }
  return new Map([...keys].flatMap(([command, all]) => (all.length > 0 ? [[command, all.at(-1)!] as const] : [])));
}

const MAC: Record<string, string> = {
  ctrl: '⌃', shift: '⇧', alt: '⌥', cmd: '⌘', meta: '⌘', enter: '⏎', escape: '⎋', backspace: '⌫', delete: '⌦', tab: '⇥',
  up: '↑', down: '↓', left: '←', right: '→',
};

/** The way VS Code writes a combination in its menus. */
export function keyLabel(key: string, mac: boolean): string {
  return key.trim().toLowerCase().split(/\s+/).map((chord) => {
    const parts = chord.split(/\+(?=.)/);
    const last = parts.pop()!.replace(/^\[(?:key|digit)?(.+)\]$/, '$1');
    const held = MODIFIERS.filter((modifier) => parts.includes(modifier));
    const name = (part: string) => (mac && MAC[part]) || part.charAt(0).toUpperCase() + part.slice(1);
    return [...held, last].map(name).join(mac ? '' : '+');
  }).join(' ');
}
