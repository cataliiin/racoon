import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDiff } from '../../src/core/diff/parseDiff.ts';
import { markChangedWords } from '../../src/core/diff/wordDiff.ts';
import type { DiffLine } from '../../src/core/types.ts';

test('code that looks like a diff header does not confuse the parser', () => {
  const [file, ...rest] = parseDiff(
    'diff --git a/x b/x\nindex 11..22 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n--- a/fake\n-diff --git a/q b/q\n+++ b/fake\n+@@ -1 +1 @@\n\\ No newline at end of file\n',
  );
  assert.equal(rest.length, 0);
  assert.deepEqual(file!.hunks[0]!.lines.map((l) => l.raw), [
    '-- a/fake', 'diff --git a/q b/q', '++ b/fake', '@@ -1 +1 @@',
  ]);
  assert.equal(file!.hunks[0]!.lines[3]!.noNewline, true);
});

test('quoted paths are decoded', () => {
  const [file] = parseDiff('diff --git "a/t\\"\\303\\256.txt" "b/t\\"\\303\\256.txt"\nold mode 100644\nnew mode 100755\n');
  assert.equal(file!.newPath, 't"î.txt');
});

test('marks only the words that changed', () => {
  const lines: DiffLine[] = [
    { kind: 'removed', text: 'const total = sum(items);' },
    { kind: 'added', text: 'const total = sumAll(items);' },
  ];
  assert.deepEqual([...markChangedWords(lines).values()], [[14, 17], [14, 20]]);
});
