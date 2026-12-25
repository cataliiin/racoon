import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { compareArchives, readArchive } from '../../src/core/formats/archives.ts';

interface Entry { readonly path: string | Buffer; readonly text?: string; readonly secret?: boolean }

function zip(entries: readonly Entry[], { before = '', comment = '' } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from(before)];
  const table = entries.map(({ path, text = '', secret = false }) => {
    const [name, content] = [Buffer.from(path as string), Buffer.from(text)];
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(secret ? 1 : 0, 8);
    entry.writeUInt32LE(secret ? 0 : crc32(content), 16);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(name.length, 28);
    parts.push(content);
    return Buffer.concat([entry, name]);
  });
  const contents = Buffer.concat(table);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(contents.length, 12);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...parts, contents, end, Buffer.from(comment)]);
}

const read = (entries: readonly Entry[]) => readArchive(zip(entries))!;

test('the files of an archive are listed by name, with their size', () => {
  const content = zip([{ path: 'b.txt', text: 'hello' }, { path: 'a/' }, { path: 'a/x.txt', text: 'x' }, { path: 'empty/' }], { before: 'MZ', comment: 'made by hand' });
  assert.deepEqual(readArchive(content)?.map(({ path, size }) => [path, size]), [['a/x.txt', 1], ['b.txt', 5], ['empty/', 0]]);
  assert.deepEqual(readArchive(zip([])), []);
});

test('names that are not Unicode are read, and hidden marks in names are shown', () => {
  assert.deepEqual(read([{ path: Buffer.from([0x63, 0xe9]) }, { path: 'a\u202egpj.exe' }]).map(({ path }) => path), ['a\\u{202e}gpj.exe', 'cé']);
});

test('damaged archives are not read', () => {
  const content = zip([{ path: 'a.txt', text: 'hello' }, { path: 'b.txt', text: 'hello' }]);
  assert.equal(readArchive(Buffer.from('not an archive, only a longer text')), null);
  assert.equal(readArchive(Buffer.alloc(0)), null);
  for (let length = 0; length < content.length; length++) assert.equal(readArchive(content.subarray(0, length)), null);
  const fewer = Buffer.from(content);
  fewer.writeUInt16LE(1, content.length - 12);
  assert.equal(readArchive(fewer), null);
});

test('archives are compared by the content of their files', () => {
  const before = read([{ path: 'same', text: 'same' }, { path: 'gone', text: 'old' }, { path: 'text', text: 'one' }, { path: 'key', text: 'abc', secret: true }]);
  const after = read([{ path: 'text', text: 'two' }, { path: 'key', text: 'abd', secret: true }, { path: 'same', text: 'same' }, { path: 'fresh', text: 'newer' }]);
  assert.deepEqual(compareArchives(before, after), {
    same: 1,
    changes: [
      { kind: 'added', path: 'fresh', oldSize: null, newSize: 5 },
      { kind: 'deleted', path: 'gone', oldSize: 3, newSize: null },
      { kind: 'unknown', path: 'key', oldSize: 3, newSize: 3 },
      { kind: 'changed', path: 'text', oldSize: 3, newSize: 3 },
    ],
  });
});

test('a name found twice in an archive counts twice', () => {
  const once = read([{ path: 'a', text: 'one' }]);
  const twice = read([{ path: 'a', text: 'one' }, { path: 'a', text: 'evil' }]);
  assert.deepEqual(compareArchives(once, twice), { same: 1, changes: [{ kind: 'added', path: 'a', oldSize: null, newSize: 4 }] });
});
