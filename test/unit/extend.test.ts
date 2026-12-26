import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileParts } from '../../src/core/diff/splitFile.ts';
import { extendChoices } from '../../src/core/edits/extend.ts';

const fn = (name: string, body: number) =>
  [`export function ${name}() {`, ...Array.from({ length: body }, (_, index) => `  step${index}();`), '}', ''];
// Imports 1-2, one() 3-14, long() 16-117, two() 119-122
const lines = ["import a from 'a';", '', ...fn('one', 10), ...fn('long', 100), ...fn('two', 2)].slice(0, -1);
const parts = fileParts('a.ts', lines);
const total = lines.length;
const at = (first: number, last: number) => {
  const { above, below } = extendChoices(parts, { first, last, total });
  const words = ({ label, lines: count, of }: { label: string; lines: number; of?: number }) => `${label}: ${count}${of ? ` of ${of}` : ''}`;
  return { above: above.map(words), below: below.map(words) };
};

test('the choices follow the functions of the file', () => {
  assert.deepEqual(parts.map(({ from, to, label }) => [from, to, label]),
    [[1, 1, 'Line 1'], [3, 14, 'one()'], [16, 117, 'long()'], [119, 122, 'two()']]);
  assert.deepEqual(at(6, 8), {
    above: ['Start of one(): 3', 'Start of file: 5'],
    below: ['End of one(): 6', '10 lines: 10', 'End of file: 114'],
  });
  // At the edge of a function it is the turn of the next one, blank lines in between or not.
  for (const last of [14, 15]) {
    assert.deepEqual(at(3, last), {
      above: ['Start of file: 2'],
      below: [`Part of long(): 40 of ${117 - last}`, '10 lines: 10', `End of file: ${total - last}`],
    });
  }
  assert.deepEqual(at(119, 122), { above: ['Part of long(): 40 of 103', '10 lines: 10', 'Start of file: 118'], below: [] });
  assert.deepEqual(at(118, 120).above[0], 'Part of long(): 40 of 102');
  assert.deepEqual(at(20, 100).below, ['End of long(): 17', '10 lines: 10', 'End of file: 22']);
  assert.deepEqual(at(16, 117), { above: ['one(): 13', '10 lines: 10', 'Start of file: 15'], below: ['End of file: 5'] });
  assert.deepEqual(at(1, total), { above: [], below: [] });
});

test('without functions there are still lines and the ends of the file', () => {
  const plain = Array.from({ length: 50 }, (_, index) => `row ${index}`);
  assert.deepEqual(fileParts('a.txt', plain), []);
  assert.deepEqual(extendChoices([], { first: 5, last: 20, total: 50 }), {
    above: [{ label: 'Start of file', lines: 4 }],
    below: [{ label: '10 lines', lines: 10 }, { label: 'End of file', lines: 30 }],
  });
});

test('every choice stays in the file and gets to its end', () => {
  for (let first = 1; first <= total + 1; first++) for (const last of [first - 1, first, Math.min(total, first + 7)]) {
    if (last > total) continue;
    let [top, bottom] = [first, last];
    for (let steps = 0; top > 1 || bottom < total; steps++) {
      const { above, below } = extendChoices(parts, { first: top, last: bottom, total });
      for (const { lines: count } of above) assert.ok(count > 0 && count < top, `${top}`);
      for (const { lines: count } of below) assert.ok(count > 0 && bottom + count <= total, `${bottom}`);
      assert.equal(new Set(above.map((choice) => choice.lines)).size, above.length);
      top -= above[0]?.lines ?? 0;
      bottom += below[0]?.lines ?? 0;
      assert.ok(steps < 20);
    }
  }
});
