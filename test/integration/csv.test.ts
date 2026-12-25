import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { Project } from './project.ts';

test('blocks of CSV files come as tables too, unless the file cannot be read', async (t) => {
  const project = new Project(t);
  const rows = Array.from({ length: 30 }, (_, index) => `${index},item ${index},${index * 10}\r\n`).join('');
  project.write('stock.csv', `id,name,price\r\n${rows}`);
  project.write('bad.csv', 'a,b\n1,2\n');
  project.commit('start');
  project.edit('stock.csv', '20,item 20,200', '20,item 20,205');
  project.edit('bad.csv', '1,2', '1,"2');
  project.write('new.tsv', 'a\tb\nx\ty\n');
  const session = await project.open();
  const preview = async (name: string) => (await panelState(session, new Highlighter(), name)).file!.blocks[0]!.preview;

  const stock = await preview('stock.csv');
  assert.ok(stock && 'rows' in stock);
  assert.deepEqual(stock.head?.map(({ text }) => text), ['id', 'name', 'price']);
  assert.deepEqual(stock.rows.map(({ change, line }) => [change, line]), [['same', 19], ['same', 20], ['same', 21], ['changed', 22], ['same', 23], ['same', 24], ['same', 25]]);
  assert.deepEqual(stock.rows[3]!.cells[2], { text: '205', change: 'changed', was: '200' });
  assert.equal(await preview('bad.csv'), null);
  const fresh = await preview('new.tsv');
  assert.ok(fresh && 'rows' in fresh);
  assert.deepEqual(fresh.rows.map(({ change }) => change), ['added']);
});
