import assert from 'node:assert/strict';
import { test } from 'node:test';
import { highlightLines } from '../../src/core/formats/highlight.ts';

test('highlighting keeps the text of every line', () => {
  const code = 'const a = `x\n${b}`; // <b>&amp;\n/* c\n d */\n';
  const lines = highlightLines('a.ts', code)!;
  assert.equal(lines.map((l) => l.map(([text]) => text).join('')).join('\n'), code);
  assert.equal(lines[3]![0]![1], 'comment');
  assert.equal(highlightLines('a.unknown', code), null);
});
