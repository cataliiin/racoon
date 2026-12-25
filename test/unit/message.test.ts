import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeMessage, messageParts } from '../../src/core/review/message.ts';
import { type Anchor, anchorOf, type Block, type DiffLine, type FileChange } from '../../src/core/types.ts';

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
