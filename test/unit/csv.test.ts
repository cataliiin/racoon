import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTable, readTable, type TableCell, tableChange } from '../../src/core/formats/csv.ts';

type Line = Parameters<typeof tableChange>[2][number];

/** A change where everything between the common start and end was replaced, the way Git would tell it. */
function linesOf(before: string, after: string): Line[] {
  const [old, now] = [before, after].map((text) => text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined)) as [string[], string[]];
  let from = 0;
  while (from < Math.min(old.length, now.length) && old[from] === now[from]) from++;
  let tail = 0;
  while (tail < Math.min(old.length, now.length) - from && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
  return [
    ...old.slice(0, from).map((text, index): Line => ({ kind: 'context', text, oldNo: index + 1, newNo: index + 1 })),
    ...old.slice(from, old.length - tail).map((text, index): Line => ({ kind: 'removed', text, oldNo: from + index + 1 })),
    ...now.slice(from, now.length - tail).map((text, index): Line => ({ kind: 'added', text, newNo: from + index + 1 })),
  ];
}

const cell = ({ text, change, was }: TableCell) =>
  change === 'same' ? text : change === 'changed' ? `${was}>${text}` : `${change === 'added' ? '+' : '-'}${text}`;

function look(before: string | null, after: string | null, lines = linesOf(before ?? '', after ?? '')) {
  const read = (text: string | null) => (text === null ? null : readTable('a.csv', text));
  const { head, rows, hidden } = tableChange(read(before), read(after), lines);
  return { head: head?.map(cell).join('|') ?? null, rows: rows.map(({ change, line, cells }) => `${line} ${change}: ${cells.map(cell).join('|')}`), hidden };
}

const cellsOf = (path: string, text: string) => readTable(path, text)?.records.map(({ cells }) => cells);

test('CSV files are read with their quotes, line ends and separators', () => {
  assert.deepEqual(['a.csv', 'b/A.TSV', 'csv', 'a.csv.ts'].map(isTable), [true, true, false, false]);
  assert.deepEqual(cellsOf('a.csv', '\ufeffa,b\r\n"x, ""y""",\r\n\r\n"two\nlines",3'), [['a', 'b'], ['x, "y"', ''], ['two\nlines', '3']]);
  assert.deepEqual(readTable('a.csv', 'a\n\n"two\nlines"\nend')!.records.map(({ start, end }) => [start, end]), [[1, 2], [3, 5], [5, 6]]);
  assert.deepEqual(cellsOf('a.csv', 'a;b,c;d\n1;2;3'), [['a', 'b,c', 'd'], ['1', '2', '3']]);
  assert.deepEqual(cellsOf('a.tsv', 'a,b\tc'), [['a,b', 'c']]);
  assert.equal(readTable('a.csv', 'a,"b\n1,2\n'), null);
  assert.equal(readTable('a.csv', '1,Ann\n2,Bob\n')!.header, null);
});

const people = 'id,name,price\n1,Ann,10\n2,Bob,20\n3,Cid,30\n';

test('only the changed cells of a row are marked', () => {
  assert.deepEqual(look(people, people.replace('Bob,20', 'Bob,25')), { head: 'id|name|price', rows: ['2 same: 1|Ann|10', '3 changed: 2|Bob|20>25'], hidden: 0 });
  assert.deepEqual(look(people, people.replace('2,Bob,20', '2,Bob,21\n9,Zed,90')).rows, ['2 same: 1|Ann|10', '3 changed: 2|Bob|20>21', '4 added: 9|Zed|90']);
  assert.deepEqual(look(people, people.replace('2,Bob,20\n', '')).rows, ['2 same: 1|Ann|10', '3 removed: 2|Bob|20']);
});

test('columns come, go and change their name as columns', () => {
  const wider = people.replace('price', 'price,tax').replace(/(\d0)$/gm, '$1,1');
  assert.deepEqual(look(people, wider), { head: 'id|name|price|+tax', rows: ['2 same: 1|Ann|10|+1', '3 same: 2|Bob|20|+1', '4 same: 3|Cid|30|+1'], hidden: 0 });
  assert.equal(look(wider, people).rows[0], '2 same: 1|Ann|10|-1');
  assert.equal(look(people, people.replace('price', 'cost')).head, 'id|name|price>cost');
  // Another block tells about the name, this one has only a row.
  const after = people.replace('price', 'cost').replace('30', '31');
  assert.deepEqual(look(people, after, [{ kind: 'removed', text: '3,Cid,30', oldNo: 4 }, { kind: 'added', text: '3,Cid,31', newNo: 4 }]),
    { head: 'id|name|cost', rows: ['4 changed: 3|Cid|30>31'], hidden: 0 });
});

test('new and deleted files have all their rows', () => {
  assert.deepEqual(look(null, 'a,b\nx,y\n'), { head: 'a|b', rows: ['2 added: x|y'], hidden: 0 });
  assert.deepEqual(look('a,b\nx,y\n', null), { head: 'a|b', rows: ['2 removed: x|y'], hidden: 0 });
});

test('changes that a table does not show are counted', () => {
  assert.deepEqual(look('a,b\nx,y\n', 'a,b\n"x",y\n'), { head: 'a|b', rows: ['2 same: x|y'], hidden: 2 });
  assert.equal(look('a,b\nx,y\n', 'a;b\nx;y\n').hidden, 4);
  assert.equal(look('a,b\nx,y\n', 'a,b\r\nx,y\r\n').hidden, 4);
  assert.equal(look('a,b\nx,y\n', 'a,b\nx,y,\n').hidden, 0);
  assert.equal(look('a,b\nx,y\n', 'a,b\nx,y\n\n').hidden, 1);
});

test('no changed line is ever left out in silence', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const pieces = ['a', 'b', '1', '', '"q,r"', '"two\nlines"', ' x'];
  const file = () => Array.from({ length: random(7) }, () => Array.from({ length: 1 + random(4) }, () => pieces[random(pieces.length)]).join(',')).join('\n') + '\n';
  for (let round = 0; round < 3000; round++) {
    const [before, after] = [file(), file()];
    const lines = linesOf(before, after);
    const changed = lines.filter(({ kind, text }) => kind !== 'context' && text !== '').length;
    const { rows, head, hidden } = tableChange(readTable('a.csv', before), readTable('a.csv', after), lines);
    const marked = rows.some(({ change, cells }) => change !== 'same' || cells.some((one) => one.change !== 'same')) || (head ?? []).some(({ change }) => change !== 'same');
    if (changed > 0) assert.ok(marked || hidden >= changed, JSON.stringify([before, after]));
  }
});
