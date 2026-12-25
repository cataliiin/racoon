import type { CharacterRange, FontFacts } from '../../core/formats/media.ts';
import { h } from '../common/dom.ts';

/** A font that is ready to be written with. */
export interface LoadedFont {
  readonly family: string;
  readonly facts: FontFacts | null;
  readonly characters: ReadonlySet<number>;
  release(): void;
}

const SAMPLES = [
  ['The quick brown fox jumps over the lazy dog.', 28],
  ['The quick brown fox jumps over the lazy dog.', 16],
  ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', 20],
  ['abcdefghijklmnopqrstuvwxyz', 20],
  ['0123456789 .,:;!? ()[]{} @#$%&*+-=/', 20],
  ['ăâîșț ĂÂÎȘȚ áéíóú äöüß çñø', 20],
] as const;

/** A few hundred can be looked at, more would only make the page slow. */
const SHOWN = 300;
const COMPARED = 3000;

let count = 0;

export async function loadFont(url: string, facts: FontFacts | null): Promise<LoadedFont> {
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (letter) => letter.charCodeAt(0));
  const family = `reviewed-font-${++count}`;
  const face = await new FontFace(family, bytes.buffer).load();
  document.fonts.add(face);
  return { family, facts, characters: new Set(facts?.characters.flatMap(listOf)), release: () => void document.fonts.delete(face) };
}

function listOf([first, last]: CharacterRange): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** Spaces and marks for the computer have nothing to show. */
const isVisible = (character: number) => !/[\p{Z}\p{Cc}\p{Cf}\p{Cs}\p{Cn}]/u.test(String.fromCodePoint(character));

const codeOf = (character: number) => `U+${character.toString(16).toUpperCase().padStart(4, '0')}`;

function written(text: string, font: LoadedFont, size: number): HTMLElement {
  const line = h('p', { class: 'sample' }, ...[...text].map((letter) => {
    // Another font would step in for these, and nobody would know.
    const missing = font.facts !== null && letter !== ' ' && !font.characters.has(letter.codePointAt(0)!);
    return missing ? h('span', { class: 'absent', title: 'Not in this font' }, letter) : letter;
  }));
  line.style.fontFamily = `"${font.family}"`;
  line.style.fontSize = `${size}px`;
  return line;
}

function grid(characters: readonly number[], fonts: readonly LoadedFont[]): HTMLElement {
  const shown = characters.slice(0, SHOWN);
  return h('div', { class: 'glyphs' },
    ...shown.map((character) => h('span', { class: 'glyph', title: codeOf(character) }, ...fonts.map((font, index) => {
      const glyph = h('span', { class: fonts.length === 1 ? '' : index === 0 ? 'before' : 'after' }, String.fromCodePoint(character));
      glyph.style.fontFamily = `"${font.family}"`;
      return glyph;
    }))),
    characters.length > shown.length && h('span', { class: 'quiet rest' }, `and ${characters.length - shown.length} more`));
}

/** Text written with the font, and all it can write. */
export function fontSpecimen(font: LoadedFont, key: string): HTMLElement {
  const visible = [...font.characters].filter(isVisible);
  const letters = SAMPLES.filter(([text]) => font.facts === null || [...text].some((letter) => letter !== ' ' && font.characters.has(letter.codePointAt(0)!)));
  const all = h('details', {}, h('summary', { key: `${key}:all` }, `All characters (${visible.length})`));
  // Icon fonts have no letters, so their characters are the sample.
  all.open = letters.length === 0;
  const fill = () => all.open && all.childElementCount === 1 && all.append(grid(visible, [font]));
  all.addEventListener('toggle', fill);
  fill();
  return h('div', { class: 'specimen' }, ...letters.map(([text, size]) => written(text, font, size)), visible.length > 0 && all);
}

function drawnDifferently(before: LoadedFont, after: LoadedFont, characters: readonly number[]): number[] {
  const size = 48;
  const canvas = h('canvas');
  canvas.width = canvas.height = size * 2;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.textBaseline = 'alphabetic';
  const draw = ({ family }: LoadedFont, text: string) => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.font = `${size}px "${family}"`;
    context.fillText(text, size / 2, size * 1.4);
    return { width: context.measureText(text).width, pixels: new Uint32Array(context.getImageData(0, 0, canvas.width, canvas.height).data.buffer) };
  };
  return characters.filter((character) => {
    const text = String.fromCodePoint(character);
    const [old, now] = [draw(before, text), draw(after, text)];
    return Math.abs(old.width - now.width) > 0.01 || old.pixels.some((pixel, index) => pixel !== now.pixels[index]);
  });
}

/** What the new font can write that the old one could not, and the other way around. */
export function compareFonts(before: LoadedFont, after: LoadedFont): HTMLElement {
  if (!before.facts || !after.facts) return h('p', { class: 'quiet summary' }, 'The characters of these fonts could not be compared.');
  const added = [...after.characters].filter((character) => !before.characters.has(character));
  const removed = [...before.characters].filter((character) => !after.characters.has(character));
  const shared = [...after.characters].filter((character) => before.characters.has(character) && isVisible(character));
  const changed = drawnDifferently(before, after, shared.slice(0, COMPARED));
  const part = (title: string, name: string, characters: readonly number[], fonts: readonly LoadedFont[]) => characters.length > 0 &&
    h('section', { class: name }, h('h3', {}, `${title} (${characters.length})`), grid(characters, fonts));
  return h('div', { class: 'font-changes' },
    part('Removed characters', 'removed-glyphs', removed, [before]),
    part('Added characters', 'added-glyphs', added, [after]),
    part('Drawn differently, old and new', 'changed-glyphs', changed, [before, after]),
    shared.length > COMPARED && h('p', { class: 'quiet' }, `Only the first ${COMPARED} shared characters were compared.`),
    added.length + removed.length + changed.length === 0 &&
      h('p', { class: 'quiet' }, 'The characters are the same and look the same. The names, the spacing of pairs or other rules may still differ.'));
}
