import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentChange, isMarkdown, readMarkdown, type DocPart, type ShownPart } from '../../src/core/formats/markdown.ts';
import { compareLines } from '../../src/core/edits/proposal.ts';

const words = (part: DocPart) => part.cells.map((cell) => cell.map(({ text, mark }) => (mark ? `[${text}]` : text)).join('')).join(' | ');
const show = (part: ShownPart) => `${{ same: ' ', added: '+', removed: '-' }[part.change]}${part.marker && `${part.marker} `}${words(part)}`;

function change(before: string, after: string) {
  const { parts, hidden } = documentChange(readMarkdown(before), readMarkdown(after),
    compareLines(before.split('\n'), after.split('\n')));
  return { parts, hidden, shown: parts.map(show) };
}

test('every piece of a document knows its lines', () => {
  const source = [
    '---', 'title: x', '---', '# Title', '', 'One', 'two  ', 'three', '', '- a', '  - [x] b', '1. c', '',
    '> quoted', '', '| h | i |', '| - | -: |', '| 1 | 2 |', '', '```ts', 'let a;', '', 'let b;', '```', '', '***', '<b>', 'raw', '</b>', '',
    'Set', '===', '', '-', '',
  ].join('\n');
  assert.deepEqual(readMarkdown(source).map((part) =>
    [part.kind, part.start, part.end, part.marker, words(part)].join(',')), [
    'code,1,2,,front matter', 'code,2,4,,title: x', 'heading,4,5,,Title', 'text,6,9,,One two\nthree',
    'text,10,11,•,a', 'text,11,12,☑,b', 'text,12,13,1.,c', 'text,14,15,,quoted',
    'row,16,18,,h | i', 'row,18,19,,1 | 2',
    'code,20,21,,ts', 'code,21,22,,let a;', 'code,22,23,,', 'code,23,25,,let b;',
    'rule,26,27,,', 'html,27,28,,<b>', 'html,28,29,,raw', 'html,29,30,,</b>', 'heading,31,33,,Set', 'text,34,35,•,',
  ]);
});

test('changed words are marked and the rest is shown once', () => {
  const { shown, hidden } = change('# A\n\nRun the old tool.\n\n- one\n- two\n', '# A\n\nRun the new tool.\n\n- one\n- two\n- three\n');
  assert.deepEqual(shown, [' A', '-Run the [old] tool.', '+Run the [new] tool.', ' • one', ' • two', '+• three']);
  assert.equal(hidden, 0);
});

test('another look or address of the same words is a change', () => {
  assert.deepEqual(change('see this\n', 'see **this**\n').shown, ['-see [this]', '+see [this]']);
  const link = change('[site](https://a.com)\n', '[site](https://b.com)\n');
  assert.deepEqual(link.shown, ['-[site]', '+[site]']);
  assert.equal(link.parts[1]!.cells[0]![0]!.href, 'https://b.com');
  assert.equal(change('[x](javascript:a)\n', '').parts[0]!.cells[0]![0]!.href, 'javascript:a', 'no address is kept back');
});

test('changes that do not show in the text are counted', () => {
  assert.deepEqual(change('one\ntwo\n', 'one two\n'), { ...change('one\ntwo\n', 'one two\n'), shown: [' one two'], hidden: 3 });
  assert.equal(change('* a\n', '- a\n').hidden, 2);
  assert.equal(change('a\n\n[x]: http://a\n', 'a\n\n[x]: http://b\n').hidden, 2, 'a definition nobody uses here');
  assert.equal(change('a\n\n\nb\n', 'a\n\nb\n').hidden, 1, 'only a blank line');
  assert.equal(change('a\n', 'a\n\nb\n').hidden, 0, 'the blank line belongs to the new text');
  assert.equal(change('a\n', 'a\n<!-- hidden -->\n').hidden, 0, 'comments are shown');
});

test('the fences of new code are part of it', () => {
  assert.equal(change('a\n', 'a\n\n```\nb\n```\n').hidden, 0);
  assert.equal(change('a\n', 'a\n\n```ts\nb\nc\n```\n').hidden, 0);
});

test('new numbers do not repeat the items', () => {
  const { shown, parts, hidden } = change('1. a\n2. b\n', '1. new\n2. a\n3. b\n');
  assert.deepEqual(shown, ['+1. new', ' 2. a', ' 3. b']);
  assert.deepEqual(parts.map((part) => part.renumbered ?? false), [false, true, true]);
  assert.equal(hidden, 0);
});

test('tables and code change row by row', () => {
  assert.deepEqual(change('| a | b |\n|--|--|\n| 1 | 2 |\n| 3 | 4 |\n', '| a | b |\n|--|--|\n| 1 | 5 |\n| 3 | 4 |\n').shown,
    [' a | b', '-1 | [2]', '+1 | [5]', ' 3 | 4']);
  assert.deepEqual(change('```\na\nb\n```\n', '```\na\nc\n```\n').shown, [' a', '-b', '+c']);
});

test('only Markdown files are read as documents', () => {
  assert.deepEqual(['a/README.MD', 'x.markdown', 'md', 'a.mdx', 'a.txt'].map(isMarkdown), [true, true, false, false, false]);
});
