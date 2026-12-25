import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brotliCompressSync, deflateSync } from 'node:zlib';
import { readFont } from '../../src/core/formats/fonts.ts';

const u16 = (...values: number[]) => Buffer.from(values.flatMap((value) => [(value >> 8) & 255, value & 255]));
const u32 = (...values: number[]) => u16(...values.flatMap((value) => [value >>> 16, value & 0xffff]));

const utf16 = (text: string) => Buffer.from(text, 'utf16le').swap16();
const texts = [[1, 'Demo'], [2, 'Bold'], [5, 'Version 2.10; made by hand']] as const;
const name = (() => {
  let offset = 0;
  const entries = texts.map(([id, text]) => {
    const entry = u16(3, 1, 0x409, id, text.length * 2, offset);
    offset += text.length * 2;
    return entry;
  });
  return Buffer.concat([u16(0, texts.length, 6 + 12 * texts.length), ...entries, ...texts.map(([, text]) => utf16(text))]);
})();
/** A to C, where B has no glyph, and the end mark. */
const format4 = u16(4, 0, 0, 4, 0, 0, 0, 0x43, 0xffff, 0, 0x41, 0xffff, 0, 1, 4, 0, 1, 0, 2);
const cmap4 = Buffer.concat([u16(0, 1, 3, 1), u32(12), format4]);
const cmap12 = Buffer.concat([u16(0, 1, 3, 10), u32(12), u16(12, 0), u32(0, 0, 2, 0x41, 0x43, 1, 0x1f600, 0x1f600, 4)]);
const maxp = Buffer.concat([u32(0x10000), u16(3)]);

type Table = readonly [tag: string, content: Buffer];

function sfnt(tables: readonly Table[]): Buffer {
  let offset = 12 + 16 * tables.length;
  const entries = tables.map(([tag, content]) => {
    const entry = Buffer.concat([Buffer.from(tag), u32(0, offset, content.length)]);
    offset += content.length;
    return entry;
  });
  return Buffer.concat([u32(0x10000), u16(tables.length, 0, 0, 0), ...entries, ...tables.map(([, content]) => content)]);
}

function woff(tables: readonly Table[]): Buffer {
  let offset = 44 + 20 * tables.length;
  const packed = tables.map(([tag, content]) => {
    const small = deflateSync(content);
    return { tag, content, bytes: small.length < content.length ? small : content };
  });
  const entries = packed.map(({ tag, content, bytes }) => {
    const entry = Buffer.concat([Buffer.from(tag), u32(offset, bytes.length, content.length, 0)]);
    offset += bytes.length;
    return entry;
  });
  return Buffer.concat([Buffer.from('wOFF'), u32(0x10000, 0), u16(tables.length), Buffer.alloc(30), ...entries, ...packed.map(({ bytes }) => bytes)]);
}

/** With outlines first, which take another size than they say, and a table without a number. */
function woff2(numbered: readonly (readonly [index: number, content: Buffer])[]): Buffer {
  const outline = Buffer.alloc(200, 7);
  const directory = Buffer.concat([
    Buffer.from([10, 0x83, 0x74, 0x81, 0x48]), Buffer.from([63]), Buffer.from('Test'), Buffer.from([1]),
    ...numbered.map(([index, content]) => Buffer.from([index, 0x80 | (content.length >> 7), content.length & 127])),
  ]);
  const content = brotliCompressSync(Buffer.concat([outline, Buffer.from('x'), ...numbered.map(([, bytes]) => bytes)]));
  return Buffer.concat([Buffer.from('wOF2'), u32(0x10000, 0), u16(numbered.length + 2, 0), u32(0, content.length), Buffer.alloc(24), directory, content]);
}

const facts = { name: 'Demo Bold', version: '2.10', glyphs: 3 };

test('fonts tell their name, version and characters in every format', () => {
  const expected = { ...facts, characters: [[0x41, 0x41], [0x43, 0x43]] };
  assert.deepEqual(readFont(sfnt([['cmap', cmap4], ['maxp', maxp], ['name', name]])), expected);
  assert.deepEqual(readFont(woff([['cmap', cmap4], ['maxp', maxp], ['name', name]])), expected);
  // A number starting with zeros is still the same number.
  assert.deepEqual(readFont(woff2([[0, cmap4], [4, maxp], [5, name]])), expected);
});

test('characters beyond the first 65536 are found', () => {
  assert.deepEqual(readFont(sfnt([['cmap', cmap12], ['maxp', maxp]])), { name: '', version: '', glyphs: 3, characters: [[0x41, 0x43], [0x1f600, 0x1f600]] });
});

test('damaged fonts are not read, and do not take forever', () => {
  const font = sfnt([['cmap', cmap4], ['maxp', maxp], ['name', name]]);
  assert.equal(readFont(Buffer.from('not a font')), null);
  assert.equal(readFont(Buffer.alloc(0)), null);
  for (let length = 0; length < font.length; length += 7) readFont(font.subarray(0, length));
  const endless = Buffer.concat([u16(0, 1, 3, 10), u32(12), u16(12, 0), u32(0, 0, 0xffffffff, 5, 0x10ffff, 1, 5, 0x10ffff, 1)]);
  assert.deepEqual(readFont(sfnt([['cmap', endless], ['maxp', maxp]]))?.characters, [[5, 0x10ffff]]);
});
