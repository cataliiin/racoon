import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyChanges, applyProposal } from '../../src/core/edits/applyCode.ts';
import type { Block, Thread } from '../../src/core/types.ts';
import { proposalLines } from '../../src/session/view/lines.ts';
import { compareLines, placesAfter, placesElsewhere, readWritten, type Region, shiftRegion, widerRange, withChanges } from '../../src/core/edits/proposal.ts';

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

test('lines brought in around a block carry the changes already made there', () => {
  const changes = [
    { line: 1, removed: [], added: ['import'] },
    { line: 4, removed: ['d', 'e'], added: ['D'] },
    { line: 9, removed: ['i'], added: [] },
  ];
  assert.deepEqual(widerRange(5, 7, changes), [4, 7], 'a change is never cut in two');
  assert.deepEqual(widerRange(6, 7, changes), [6, 7]);
  const { lines, left } = withChanges(['d', 'e', 'f'], 4, changes);
  assert.deepEqual(lines, ['D', 'f']);
  assert.deepEqual(left.map(({ line }) => line), [1, 9]);
  assert.deepEqual(withChanges(['a', 'b'], 1, changes).lines, ['import', 'a', 'b']);
});

test('changes away from the block are found where they are in the edited text', () => {
  const place = { start: 3, count: 2 };
  const lines = ['x', 'y', 'z'];
  const outside = [
    { line: 1, removed: [], added: ['new', 'new'] },
    { line: 2, removed: ['b'], added: [] },
    { line: 7, removed: ['g'], added: ['G'] },
  ];
  // new new a c | x y z | f G
  assert.deepEqual(placesElsewhere(place, { lines, outside }), [
    { start: 0, count: 2 }, { start: 3, count: 0 }, { start: 8, count: 1 },
  ]);
});

test('whatever is written, and wherever, goes to the file as it is and can be taken back', () => {
  let seed = 7;
  const random = (below: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * below);
  let count = 0;
  const line = () => (random(6) === 0 ? '' : random(4) === 0 ? '}' : `line ${count++}`);
  const some = (length: number) => Array.from({ length }, line);
  const edit = (lines: string[]) => [...lines.flatMap((text) => [[text], [text], [text], [text], [], [line()], [line(), text]][random(7)]!), ...some(random(8) === 0 ? 1 : 0)];
  const join = (lines: string[]) => lines.map((text) => `${text}\n`).join('');
  for (let round = 0; round < 20_000; round++) {
    const file = some(1 + random(9));
    const start = random(file.length + 1);
    const size = random(3) === 0 ? 0 : random(file.length - start + 1);
    const mine = some(random(4));
    // An empty line alone reads as deleting the block.
    if (mine.join('') === '' && mine.length > 0) continue;
    const above = edit(file.slice(0, start));
    const [original, edited] = [join(file), join([...above, ...mine, ...edit(file.slice(start + size))])];
    const at = join(above).length;
    const { code, lines, first: from, outside } = readWritten(original, edited, { start, count: size }, { start: at, end: at + mine.join('\n').length });
    if (code === '' && lines.length > 0) continue;
    const old = file.slice(start, start + size);
    const block = {
      kind: 'code', newStart: size === 0 ? start : start + 1, newCount: size, lines: old.map((text) => ({ kind: 'context', text })),
    } as unknown as Block;
    const about = JSON.stringify({ original, edited, start, size, outside });
    assert.equal(applyProposal(original, block, code, outside), edited, about);
    if (lines.length > 0) assert.deepEqual(edited.split('\n').slice(from, from + lines.length), lines, about);
    const { first, reversed, above: before } = placesAfter(block, lines, outside);
    assert.equal(applyChanges(edited, reversed.toSpliced(before, 0, { line: first, removed: lines, added: old })), original, about);
  }
});
