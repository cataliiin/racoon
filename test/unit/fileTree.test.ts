import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileTree, filesIn, type Folder } from '../../src/core/util/fileTree.ts';

type Plain = string | (string | Plain)[];
const plain = (item: Folder | string): Plain =>
  typeof item === 'string' ? item : [item.name, item.path, ...item.children.map(plain)];

test('groups files by folder and joins folders that hold only one', () => {
  const paths = ['README.md', 'src/app/api/a.ts', 'src/app/api/b.ts', 'src/app/main.ts', 'test/unit/deep/x.ts', 'z.ts'];
  const tree = fileTree(paths);
  assert.deepEqual(tree.map(plain), [
    'README.md',
    ['src/app', 'src/app', ['api', 'src/app/api', 'src/app/api/a.ts', 'src/app/api/b.ts'], 'src/app/main.ts'],
    ['test/unit/deep', 'test/unit/deep', 'test/unit/deep/x.ts'],
    'z.ts',
  ]);
  assert.deepEqual(tree.flatMap((item) => (typeof item === 'string' ? item : filesIn(item))), paths);
});

test('a folder appears once, even when its files are apart', () => {
  assert.deepEqual(fileTree(['a/x.ts', 'b.ts', 'a/lock.json']).map(plain), [['a', 'a', 'a/x.ts', 'a/lock.json'], 'b.ts']);
  assert.deepEqual(fileTree([]), []);
});
