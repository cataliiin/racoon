import { brotliDecompressSync, inflateSync } from 'node:zlib';
import type { CharacterRange, FontFacts } from './media.ts';

/** No honest font unpacks to more than this. */
const MAX_UNPACKED = 200_000_000;

const word = (text: string) => text.charCodeAt(0) * 0x1000000 + (text.charCodeAt(1) << 16) + (text.charCodeAt(2) << 8) + text.charCodeAt(3);

type Tables = (tag: string) => Buffer | null;

function plainTables(font: Buffer): Tables {
  return (tag) => {
    for (let entry = 12, left = font.readUInt16BE(4); left > 0; left--, entry += 16) {
      if (font.readUInt32BE(entry) !== word(tag)) continue;
      const start = font.readUInt32BE(entry + 8);
      return font.subarray(start, start + font.readUInt32BE(entry + 12));
    }
    return null;
  };
}

function woffTables(font: Buffer): Tables {
  return (tag) => {
    for (let entry = 44, left = font.readUInt16BE(12); left > 0; left--, entry += 20) {
      if (font.readUInt32BE(entry) !== word(tag)) continue;
      const [start, packed, size] = [4, 8, 12].map((offset) => font.readUInt32BE(entry + offset)) as [number, number, number];
      const content = font.subarray(start, start + packed);
      return packed < size ? inflateSync(content, { maxOutputLength: MAX_UNPACKED }) : content;
    }
    return null;
  };
}

/** Tables that WOFF2 names by number; the others are not needed here. */
const NUMBERED: Record<number, string> = { 0: 'cmap', 4: 'maxp', 5: 'name', 10: 'glyf', 11: 'loca' };

function woff2Tables(font: Buffer): Tables {
  let at = 48;
  const number = () => {
    let value = 0;
    for (let count = 0; count < 5; count++) {
      const byte = font.readUInt8(at++);
      value = value * 128 + (byte & 127);
      if (byte < 128) return value;
    }
    throw new RangeError('A number that is too long');
  };
  const places = new Map<string, readonly [start: number, end: number]>();
  let start = 0;
  for (let left = font.readUInt16BE(12); left > 0; left--) {
    const flags = font.readUInt8(at++);
    let tag = NUMBERED[flags & 63] ?? '';
    if ((flags & 63) === 63) {
      tag = font.toString('latin1', at, at + 4);
      at += 4;
    }
    const size = number();
    // Outlines are rearranged unless told otherwise; for the other tables it is the other way around.
    const isOutline = tag === 'glyf' || tag === 'loca';
    const rearranged = isOutline ? flags >> 6 !== 3 : flags >> 6 !== 0;
    const length = rearranged ? number() : size;
    places.set(tag, [start, start + length]);
    start += length;
  }
  const content = brotliDecompressSync(font.subarray(at, at + font.readUInt32BE(20)), { maxOutputLength: MAX_UNPACKED });
  return (tag) => {
    const place = places.get(tag);
    return place ? content.subarray(...place) : null;
  };
}

function namesOf(table: Buffer): (id: number) => string {
  const texts = table.readUInt16BE(4);
  const found = new Map<number, { text: string; rank: number }>();
  for (let entry = 6, left = table.readUInt16BE(2); left > 0; left--, entry += 12) {
    const [platform, , language, id, length, offset] =
      [0, 2, 4, 6, 8, 10].map((place) => table.readUInt16BE(entry + place)) as [number, number, number, number, number, number];
    const bytes = table.subarray(texts + offset, texts + offset + length);
    const rank = platform === 3 && language === 0x409 ? 3 : platform === 3 ? 2 : platform === 0 ? 1 : 0;
    if (rank < (found.get(id)?.rank ?? -1)) continue;
    const text = platform === 1 ? bytes.toString('latin1')
      : Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16().toString('utf16le');
    found.set(id, { text: text.trim(), rank });
  }
  return (id) => found.get(id)?.text ?? '';
}

function charactersOf(table: Buffer): CharacterRange[] {
  let best: { at: number; rank: number } | null = null;
  for (let entry = 4, left = table.readUInt16BE(2); left > 0; left--, entry += 8) {
    const [platform, encoding] = [table.readUInt16BE(entry), table.readUInt16BE(entry + 2)];
    const at = table.readUInt32BE(entry + 4);
    const format = table.readUInt16BE(at);
    if ((format !== 4 && format !== 12) || (platform !== 0 && platform !== 3)) continue;
    // Symbol fonts keep their characters in a place of their own.
    const rank = format === 12 ? 2 : platform === 3 && encoding === 0 ? 0 : 1;
    if (!best || rank > best.rank) best = { at, rank };
  }
  const ranges: [number, number][] = [];
  const add = (first: number, last: number) => {
    const previous = ranges.at(-1);
    if (previous && previous[1] + 1 === first) previous[1] = last;
    else ranges.push([first, last]);
  };
  if (!best) return ranges;
  const { at } = best;
  let end = -1;
  if (table.readUInt16BE(at) === 12) {
    for (let group = at + 16, left = table.readUInt32BE(at + 12); left > 0; left--, group += 12) {
      const [first, last] = [table.readUInt32BE(group), table.readUInt32BE(group + 4)];
      // Out of order, a damaged font could keep us busy forever.
      if (first <= end || last < first || last > 0x10ffff) break;
      add(first, end = last);
    }
    return ranges;
  }
  const double = table.readUInt16BE(at + 6);
  for (let segment = at + 14; segment < at + 14 + double; segment += 2) {
    const last = table.readUInt16BE(segment);
    const first = table.readUInt16BE(segment + double + 2);
    const delta = table.readUInt16BE(segment + 2 * double + 2);
    const place = segment + 3 * double + 2;
    const offset = table.readUInt16BE(place);
    if (first <= end || last < first) break;
    end = last;
    for (let character = first; character <= last && character < 0xffff; character++) {
      const glyph = offset === 0 ? character : table.readUInt16BE(place + offset + 2 * (character - first));
      // The first glyph stands for what is missing.
      if (offset === 0 ? ((glyph + delta) & 0xffff) !== 0 : glyph !== 0) add(character, character);
    }
  }
  return ranges;
}

/** What a font says about itself; null when it cannot be read. */
export function readFont(content: Buffer): FontFacts | null {
  try {
    const kind = content.toString('latin1', 0, 4);
    const tables = kind === 'wOF2' ? woff2Tables(content) : kind === 'wOFF' ? woffTables(content) : plainTables(content);
    const [cmap, maxp, name] = [tables('cmap'), tables('maxp'), tables('name')];
    if (!cmap || !maxp) return null;
    const say = name ? namesOf(name) : () => '';
    return {
      name: [say(16) || say(1), say(17) || say(2)].filter(Boolean).join(' '),
      version: say(5).replace(/^version\s*/i, '').split(';')[0]!.trim(),
      glyphs: maxp.readUInt16BE(4),
      characters: charactersOf(cmap),
    };
  } catch {
    return null;
  }
}
