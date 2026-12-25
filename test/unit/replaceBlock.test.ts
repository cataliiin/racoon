import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWritten, replaceBlock } from '../../src/core/edits/proposal.ts';

const CODES = ['', 'x', 'x\ny', 'x\n', '\nx', 'a', 'same\nlines\nhere'];

test('starting from another version replaces the block alone, wherever it is', () => {
  for (const above of [[], ['a'], ['a', '']]) for (const below of [[], ['z'], ['', 'z']]) {
    for (const now of CODES) for (const code of CODES) {
      const block = now === '' ? [] : now.split('\n');
      const edited = [...above, ...block, ...below].join('\n');
      const { offset, length, text, region } = replaceBlock(edited, { first: above.length, count: block.length }, code);
      const result = edited.slice(0, offset) + text + edited.slice(offset + length);
      const about = JSON.stringify({ above, below, now, code, result });
      const isEndLeft = code === '' && now !== '' && below.length === 0;
      assert.equal(result, [...above, ...(code === '' && !isEndLeft ? [] : code.split('\n')), ...below].join('\n'), about);

      const place = { start: above.length, count: block.length };
      const wide = above.length + below.length > 0 && result !== '';
      if (wide) {
        const written = readWritten(`${edited}\n`, `${result}\n`, place, region);
        assert.deepEqual([written.code, written.outside], [code, []], about);
      }
    }
  }
});
