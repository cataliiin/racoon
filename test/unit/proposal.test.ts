import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Thread } from '../../src/core/types.ts';
import { proposalLines } from '../../src/session/viewModel.ts';
import { compareLines, readWritten, type Region, shiftRegion } from '../../src/core/proposal.ts';

const ORIGINAL = ['top', '', 'a', 'b', 'c', '', 'end', ''].join('\n');
const PLACE = { start: 2, count: 3 };
const START: Region = { start: 5, end: 10 };

/** Replays edits given as [text to find, replacement], the way an editor reports them. */
function write(...edits: [string, string][]) {
  let text = ORIGINAL;
  let region = START;
  for (const [find, replacement] of edits) {
    const offset = text.indexOf(find);
    assert.ok(offset >= 0);
    region = shiftRegion(region, { offset, length: find.length, text: replacement });
    text = text.slice(0, offset) + replacement + text.slice(offset + find.length);
  }
  const { code, outside } = readWritten(ORIGINAL, text, PLACE, region);
  return { code, outside };
}

test('reads the block after edits inside it', () => {
  assert.deepEqual(write(), { code: 'a\nb\nc', outside: [] });
  assert.deepEqual(write(['b', 'b1\nb2']), { code: 'a\nb1\nb2\nc', outside: [] });
  assert.deepEqual(write(['a\n', 'first\na\n'], ['c\n', 'c\nlast\n']), { code: 'first\na\nb\nc\nlast', outside: [] });
});

test('edits elsewhere are told apart from the block', () => {
  assert.deepEqual(write(['top', 'import x;\ntop'], ['b', 'B'], ['end', 'END']), {
    code: 'a\nB\nc',
    outside: [
      { line: 1, removed: [], added: ['import x;'] },
      { line: 7, removed: ['end'], added: ['END'] },
    ],
  });
});

test('an emptied block means deletion, with or without its line break', () => {
  assert.deepEqual(write(['a\nb\nc', '']), { code: '', outside: [] });
  assert.deepEqual(write(['a\nb\nc\n', '']), { code: '', outside: [] });
});

test('joining the block with its neighbours loses nothing', () => {
  assert.deepEqual(write(['\na', 'a']), { code: 'a\nb\nc', outside: [{ line: 2, removed: [''], added: [] }] });
});

test('works with CRLF', () => {
  const original = ORIGINAL.replaceAll('\n', '\r\n');
  const at = original.indexOf('b');
  const region = shiftRegion({ start: 7, end: 14 }, { offset: at, length: 1, text: 'x\r\ny' });
  const edited = original.replace('b', 'x\r\ny');
  assert.equal(readWritten(original, edited, PLACE, region).code, 'a\nx\ny\nc');
});

test('compares a proposal with the block, line by line', () => {
  const lines = compareLines(['a', 'b', 'c'], ['a', 'B', 'new', 'c']);
  assert.deepEqual(lines.map(({ kind, text, oldNo, newNo }) => [kind, text, oldNo, newNo]), [
    ['context', 'a', 1, 1], ['removed', 'b', 2, undefined],
    ['added', 'B', undefined, 2], ['added', 'new', undefined, 3], ['context', 'c', 3, 4],
  ]);
  assert.deepEqual(compareLines([], ['a']).map((line) => line.kind), ['added']);
  assert.deepEqual(compareLines(['a'], ['a']).map((line) => line.kind), ['context']);
});

test('a proposal shows its changes with their words, and leaves out what is far', () => {
  const code = Array.from({ length: 30 }, (_, i) => `const v${i} = total(${i});`);
  const anchor = { path: 'a.ts', kind: 'code', label: null, newStart: 11, newCount: 30, code, removed: [] };
  const thread = { origin: anchor, track: anchor, code: code.join('\n').replace('total(15)', 'half(15)') };
  const lines = proposalLines(thread as unknown as Thread)!;
  assert.deepEqual(lines.map((line) => line.kind), [
    'gap', 'context', 'context', 'context', 'removed', 'added', 'context', 'context', 'context', 'gap',
  ]);
  assert.equal(lines[0]!.spans[0]![0], '⋯ 12 unchanged lines');
  assert.equal(lines[4]!.oldNo, 26);
  assert.equal(lines[5]!.newNo, 26);
  assert.equal(lines[5]!.spans.filter(([, , mark]) => mark).map(([text]) => text).join(''), 'half');
});
