import assert from 'node:assert/strict';
import { test } from 'node:test';
import { highlightLines } from '../../src/core/highlight.ts';
import { composeMessage, messageParts } from '../../src/core/message.ts';
import { parseDiff } from '../../src/core/parseDiff.ts';
import { enclosingLabel, splitNewFile } from '../../src/core/symbols.ts';
import { similarity } from '../../src/core/tracking.ts';
import { type Anchor, anchorOf, type Block, type DiffLine, type FileChange } from '../../src/core/types.ts';
import { markChangedWords } from '../../src/core/wordDiff.ts';

function label(path: string, code: string): string | null {
  const lines = code.split('\n');
  const at = lines.findIndex((line) => line.includes('<<'));
  return enclosingLabel(path, lines.slice(0, at), [lines[at]!.replace('<<', '')]);
}

test('names the enclosing declaration in several languages', () => {
  assert.equal(label('a.ts', 'export class Order {\n  private async save(id: string): Promise<void> {\n    if (id) {\n      go();<<'), 'Order.save()');
  assert.equal(label('a.ts', 'export const total = (a: number) => {\n  return a;<<'), 'total()');
  assert.equal(label('a.ts', 'function long(\n  a: string,\n  b: string,\n) {\n  run();<<'), 'long()');
  assert.equal(label('a.ts', 'export async function load<T>() {<<'), 'load()');
  assert.equal(label('a.py', 'class A:\n    def run(self):\n        for x in y:\n            go()<<'), 'A.run()');
  assert.equal(label('a.go', 'func (r *Repo) Save(id int) error {\n\treturn nil<<'), 'Save()');
  assert.equal(label('a.rs', 'impl Order {\n    pub fn total(&self) -> u32 {\n        1<<'), 'Order.total()');
  assert.equal(label('a.cs', 'class A\n{\n    public void Run()\n    {\n        Go();<<'), 'A.Run()');
  assert.equal(label('a.ts', 'function done() {\n  x();\n}\n\nstart();<<'), null);
  assert.equal(label('a.ts', "describe('x', () => {\n  go();<<"), "describe('x')");
  assert.equal(label('notes.md', 'class of things\n  text<<'), null);
});

test('splitting a new file keeps every line exactly once', () => {
  const method = (name: string) => `  ${name}() {\n${'    work();\n'.repeat(20)}  }\n\n`;
  const code = `// header\nimport x from 'x';\nconst a = 1;\n\n/** Docs. */\nexport function one() {\n  return 1;\n}\nconst b = 2;\n@deco\nexport class Big {\n  field = 1;\n\n${method('first')}${method('second')}${method('third')}}\n`;
  const lines = code.split('\n');
  const segments = splitNewFile('a.ts', lines);
  assert.deepEqual(segments.flatMap(({ start, end }) => lines.slice(start, end)), lines);
  assert.deepEqual(segments.map((s) => s.label), [
    null, 'one()', null, 'Big', 'Big.first()', 'Big.second()', 'Big.third()',
  ]);
  assert.ok(lines[segments[1]!.start]!.includes('Docs'), 'comments stay with their function');
});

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

test('highlighting keeps the text of every line', () => {
  const code = 'const a = `x\n${b}`; // <b>&amp;\n/* c\n d */\n';
  const lines = highlightLines('a.ts', code)!;
  assert.equal(lines.map((l) => l.map(([text]) => text).join('')).join('\n'), code);
  assert.equal(lines[3]![0]![1], 'comment');
  assert.equal(highlightLines('a.unknown', code), null);
});

test('proposed code cannot break out of its fence', () => {
  const anchor: Anchor = {
    path: 'a.md', label: null, kind: 'code', fingerprint: '', oldBlob: '', newBlob: '',
    oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, inNewFile: false, code: ['x'], removed: [],
  };
  const message = composeMessage(
    [{ thread: { id: '1', state: 'draft', comment: '', code: '````\nx', origin: anchor, track: anchor }, block: null, own: false, anchor }],
    { base: '', files: [] },
    new Set(),
  );
  assert.match(message, /\n`````md\n````\nx\n`````\n/);
  assert.match(message, /\*\*Proposed code:\*\*\n/);
});

test('long code is cut short in the message, but never what the file no longer has', () => {
  const many = (count: number, kind: DiffLine['kind'], name: string): DiffLine[] =>
    Array.from({ length: count }, (_, i) => ({ kind, text: `${name}${i};` }));
  const said = (lines: DiffLine[], inNewFile: boolean, code?: string) => {
    const block: Block = {
      id: 'b', path: 'a.ts', kind: 'code', change: inNewFile ? 'added' : 'modified', label: 'f()', lines, inNewFile, fingerprint: '',
      oldBlob: '', newBlob: '', oldStart: 1, oldCount: 1, newStart: 1, newCount: lines.filter(({ kind }) => kind !== 'removed').length,
    };
    const anchor = anchorOf(block);
    const thread = { id: '1', state: 'draft' as const, comment: 'c', ...(code !== undefined && { code }), origin: anchor, track: anchor };
    return composeMessage([{ thread, block, own: false, anchor }], { base: '', files: [] }, new Set());
  };
  const fresh = said(many(64, 'added', 'n'), true);
  assert.match(fresh, /New code, first 10 of 64 lines:\*\*\n```ts\nn0;\n[^`]*n9;\n```/);
  assert.doesNotMatch(said(many(30, 'added', 'n'), true), /first 10/);

  const changed = said([...many(3, 'context', 'c'), ...many(40, 'removed', 'old'), ...many(40, 'added', 'n')], false);
  assert.match(changed, /\n-old0;\n[^`]*\n-old20;\n[^`]*\n-old39;\n\+n0;/);
  assert.match(changed, /\n\+n3;\n@@ 32 lines left out, see the file @@\n\+n36;/);

  const code = many(64, 'added', 'n').map(({ text }) => text);
  const proposed = said(many(64, 'added', 'n'), true, code.with(30, 'mine;').join('\n'));
  assert.match(proposed, /```diff\n n0;[^`]*lines left out[^`]*\n-n30;\n\+mine;\n[^`]*lines left out[^`]*\n n63;\n```/);
  assert.match(said(many(64, 'added', 'n'), true, ''), /\nn63;\n```\n\nProposed code: delete the code above/);
});

test('a folder where everything is Ok is named once', () => {
  const listed = (paths: string[], open: string[] = [], ignored: string[] = [], commented: string[] = []) => {
    const files = [...paths, ...open].sort().map((path) => ({ path, blocks: [{ id: path, label: 'f()' }] }) as unknown as FileChange);
    const comments = commented.map((path) => {
      const anchor: Anchor = {
        path, label: null, kind: 'code', fingerprint: '', oldBlob: '', newBlob: '',
        oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, inNewFile: false, code: ['x'], removed: [],
      };
      return { thread: { id: path, state: 'draft' as const, comment: 'c', origin: anchor, track: anchor }, block: null, own: false, anchor };
    });
    const parts = messageParts(comments, { base: '', files }, new Set(paths), undefined, [], ignored);
    return parts.flatMap((part) => (part.kind === 'list' ? part.items.map(({ path, detail }) => path + detail) : []));
  };
  assert.deepEqual(listed(['src/a/1.ts', 'src/a/b/2.ts', 'src/c/3.ts', 'top.ts']), ['src/ (all changes, 3 files)', 'top.ts (all changes)']);
  // Only as far up as nothing is open, and a name that only starts the same is another folder.
  assert.deepEqual(listed(['src/a/1.ts', 'src/a/b/2.ts', 'src/c/3.ts'], ['src/ab/4.ts']), ['src/a/ (all changes, 2 files)', 'src/c/3.ts (all changes)']);
  const each = ['src/1.ts (all changes)', 'src/2.ts (all changes)'];
  assert.deepEqual(listed(['src/1.ts', 'src/2.ts'], [], ['src/skipped.ts']), each, 'an ignored file was not read');
  assert.deepEqual(listed(['src/1.ts', 'src/2.ts'], [], [], ['src/gone.ts']), each, 'a comment asks for a change there');
});

test('similarity ignores indentation', () => {
  assert.equal(similarity(['  a', 'b'], ['a', '    b', '']), 1);
  assert.equal(similarity(['a'], []), 0);
});
