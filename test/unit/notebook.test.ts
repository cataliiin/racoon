import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFile } from '../../src/core/blocks/buildFile.ts';
import { cellChange, notebookLanguage } from '../../src/core/formats/notebook.ts';
import { parseDiff, type RawFile } from '../../src/core/diff/parseDiff.ts';
import type { Block } from '../../src/core/types.ts';
import { align } from '../../src/core/diff/align.ts';

interface Made { id?: string; type?: string; source: string; run?: number; outputs?: unknown[]; metadata?: object }

function book(cells: readonly Made[], metadata: object = { kernelspec: { language: 'python' } }): string {
  return `${JSON.stringify({
    cells: cells.map(({ id, type = 'code', source, run = 1, outputs = [], metadata: own = {} }) => ({
      cell_type: type, ...(type === 'code' && { execution_count: run }), ...(id && { id }), metadata: own,
      ...(type === 'code' && { outputs }), source: source.split(/(?<=\n)/),
    })),
    metadata, nbformat: 4, nbformat_minor: 5,
  }, null, 1)}\n`;
}

/** The change the way Git tells it, but with everything that differs in one piece. */
function rawOf(before: string | null, after: string): RawFile {
  const cut = (text: string) => text.split('\n').slice(0, -1);
  const [old, now] = [before === null ? [] : cut(before), cut(after)];
  const steps = align(old, now, (line) => line)!;
  const [file] = parseDiff([`diff --git a/a.ipynb b/a.ipynb`, ...(before === null ? ['new file mode 100644'] : []), `index ${'1'.repeat(40)}..${'2'.repeat(40)}`].join('\n'));
  file!.hunks.push({
    oldStart: old.length > 0 ? 1 : 0, oldCount: old.length, newStart: 1, newCount: now.length,
    lines: steps.map(([from, to]) => ({ kind: from !== null && to !== null ? 'context' : from !== null ? 'removed' : 'added', raw: (to ?? from)!, noNewline: false })),
  });
  return file!;
}

const build = (before: string | null, after: string) => buildFile(rawOf(before, after), { text: after, editable: true }, before).blocks;
const names = (blocks: readonly Block[]) => blocks.map(({ label, change }) => `${label}: ${change}`);
const printed = (text: string) => ({ output_type: 'stream', name: 'stdout', text: [text] });

const cells: Made[] = [{ source: 'import a\nimport b' }, { type: 'markdown', source: '# Title\n\nSome text' }, { source: 'print(a)\nprint(b)', outputs: [printed('1\n')] }, { source: 'last()' }];
const withCell = (index: number, change: Partial<Made>) => cells.map((cell, at) => (at === index ? { ...cell, ...change } : cell));

test('a changed cell is a block with all its lines', () => {
  const blocks = build(book(cells), book(withCell(2, { source: 'print(a)\nprint(c)' })));
  assert.deepEqual(names(blocks), ['Cell 3: modified']);
  const { lines, kind, run, outputs, settings } = cellChange(blocks[0]!)!;
  assert.deepEqual(lines.map((line) => `${line.kind[0]} ${line.text}`), ['c print(a)', 'r print(b)', 'a print(c)']);
  assert.deepEqual([kind, run, outputs?.change, settings], ['Code', 'In [1]', 'same', null]);
});

test('new and deleted cells are found, wherever they are', () => {
  assert.deepEqual(names(build(book(cells), book([{ source: 'zero()' }, ...cells]))), ['Cell 1: added']);
  assert.deepEqual(names(build(book(cells), book([...cells, { source: 'more()' }]))), ['Cell 5: added']);
  assert.deepEqual(names(build(book(cells), book(cells.slice(0, -1)))), ['Deleted cell 4: removed']);
  assert.deepEqual(names(build(book(cells), book(withCell(3, { source: 'first()' })))), ['Cell 4: modified']);
  // The one before the last gets or loses only a comma, and could not do without it.
  assert.deepEqual(build(book(cells), book([...cells, { source: 'more()' }])).map(({ isBound }) => isBound), [true]);
  assert.deepEqual(build(book(cells), book([{ source: 'zero()' }, ...cells])).map(({ isBound }) => isBound), [undefined]);
});

test('cells that only ran again are together, apart from the ones that changed', () => {
  const again = build(book(cells), book(cells.map((cell) => ({ ...cell, run: 9, metadata: { execution: { start: 'now' } } }))));
  assert.deepEqual(again.map(({ kind, label, note }) => [kind, label, note?.split(':')[0]]), [['meta', 'Only run again', 'Cells 1, 2, 3, 4']]);
  const other = build(book(cells), book(withCell(2, { run: 9, outputs: [printed('2\n')] })));
  assert.deepEqual(names(other), ['Cell 3: modified']);
  assert.equal(cellChange(other[0]!)!.outputs?.change, 'changed');
});

test('settings of the notebook and of its cells are not left out', () => {
  assert.deepEqual(names(build(book(cells), book(cells, { kernelspec: { language: 'R' } }))), ['Notebook settings: modified']);
  const [tagged] = build(book(cells), book(withCell(0, { metadata: { tags: ['skip'] } })));
  assert.match(cellChange(tagged!)!.settings!.new!, /skip/);
  assert.deepEqual(names(build(null, book(cells))), ['Cell 1: added', 'Cell 2: added', 'Cell 3: added', 'Cell 4: added', 'Notebook settings: added']);
});

test('outputs that cannot be shown are named when they change', () => {
  const output = (html: string) => ({ output_type: 'display_data', metadata: {}, data: { 'text/html': [html], 'text/plain': ['table'], 'image/png': 'AAAA' } });
  const [block] = build(book(withCell(0, { outputs: [output('<b>1</b>')] })), book(withCell(0, { outputs: [output('<b>2</b>')] })));
  const { outputs } = cellChange(block!)!;
  assert.deepEqual([outputs?.change, outputs?.unseen, outputs?.new?.[0]?.image], ['changed', ['text/html'], 'data:image/png;base64,AAAA']);
});

test('what is not a notebook with cells on their own lines stays text', () => {
  const plain = (text: string) => buildFile(rawOf(book(cells), text), { text, editable: true }, book(cells)).blocks.every(({ label }) => !label?.startsWith('Cell'));
  assert.ok(plain('{\n "cells": [\n'));
  assert.ok(plain(`${JSON.stringify(JSON.parse(book(cells)))}\n`));
  assert.ok(plain('{\n "worksheets": []\n}\n'));
  assert.equal(notebookLanguage(book([], { language_info: { name: 'R' } })), 'r');
});

test('the same cell added twice in one place has two blocks that are not taken for each other', () => {
  const twice = build(book(cells), book([{ source: 'new()' }, { source: 'new()' }, ...cells]));
  assert.equal(twice.length, 2);
  assert.notEqual(twice[0]!.id, twice[1]!.id);
  assert.notEqual(twice[0]!.fingerprint, twice[1]!.fingerprint);
});

test('every changed line is in a block, or in a cell that says it only ran again', () => {
  let seed = 11;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const sources = ['a = 1', 'b = 2\nprint(b)', 'c()\nd()\ne()', '', '"cells": [', '{ "x": "}" }'];
  const some = (): Made[] => Array.from({ length: random(6) }, () => ({
    source: sources[random(sources.length)]!, type: random(3) === 0 ? 'markdown' : 'code', run: random(3), ...(random(2) === 0 && { id: `i${random(5)}` }), outputs: random(3) === 0 ? [printed(`${random(3)}\n`)] : [],
  }));
  for (let round = 0; round < 1500; round++) {
    const [before, after] = [book(some(), { v: random(2) }), book(some(), { v: random(2) })];
    if (before === after) continue;
    const blocks = build(before, after);
    assert.ok(blocks.length > 0);
    const lines = after.split('\n').slice(0, -1);
    const old = before.split('\n').slice(0, -1);
    // With the old lines in place of each block, only cells that ran again and commas are left.
    let result = [...lines];
    for (const block of blocks.filter(({ kind }) => kind === 'code').reverse()) {
      const at = block.newCount === 0 ? block.newStart : block.newStart - 1;
      const held = block.lines.filter(({ kind }) => kind !== 'removed').map(({ text }) => text);
      assert.deepEqual(result.slice(at, at + block.newCount), held);
      result = [...result.slice(0, at), ...block.lines.filter(({ kind }) => kind !== 'added').map(({ text }) => text), ...result.slice(at + block.newCount)];
    }
    const loose = (all: string[]) => all.map((line) => line.replace(/^( {2}\}),$/, '$1').replace(/"execution_count": \d+/, '"execution_count": 0'));
    if (blocks.some(({ kind }) => kind === 'meta')) assert.deepEqual(loose(result), loose(old));
    else assert.deepEqual(result.map((line) => line.replace(/^( {2}\}),$/, '$1')), old.map((line) => line.replace(/^( {2}\}),$/, '$1')));
    // Putting back one block alone must leave a notebook that opens.
    for (const block of blocks.filter(({ kind, isBound }) => kind === 'code' && !isBound)) {
      const at = block.newCount === 0 ? block.newStart : block.newStart - 1;
      const back = [...lines.slice(0, at), ...block.lines.filter(({ kind }) => kind !== 'added').map(({ text }) => text), ...lines.slice(at + block.newCount)];
      assert.doesNotThrow(() => JSON.parse(back.join('\n')), `${block.label}\n${before}\n${after}`);
    }
  }
});
