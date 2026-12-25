import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTable, tableChange } from '../../src/core/formats/csv.ts';
import type { ShownPart } from '../../src/core/formats/markdown.ts';
import type { DiffLine } from '../../src/core/types.ts';
import { documentPairs, documentSide, type Gap, tableSide } from '../../src/shared/previewSides.ts';

/** ' a' is the same, '-a' deleted and '+a' added; '|' starts a row of a table, '||' its first one. */
function parts(...source: string[]): ShownPart[] {
  return source.map((line) => {
    const [, bars, words] = /^(\|*)(.*)$/.exec(line.slice(1))!;
    return {
      kind: bars ? 'row' : 'text', level: 0, depth: 0, quote: 0, marker: '', align: [], first: bars === '||',
      cells: [[{ text: words!, styles: [] }]], change: line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'same',
    };
  });
}
const text = (part: ShownPart | Gap) => (part.kind === 'gap' ? part.text : part.cells[0]![0]!.text);

test('one version of a text leaves a mark where the other one has something of its own', () => {
  const change = parts(' a', '-b', '+B', '-c', ' d', '-e', '-f', ' g', '+h');
  assert.deepEqual(documentSide(change, 'new').map(text), ['a', 'B', 'd', '2 parts deleted here', 'g', 'h']);
  assert.deepEqual(documentSide(change, 'old').map(text), ['a', 'b', 'c', 'd', 'e', 'f', 'g', '1 part added here']);
});

test('an item has the number of its own version', () => {
  const [item] = parts(' a');
  const change: ShownPart[] = [{ ...item!, marker: '3.', renumbered: true, oldMarker: '2.' }];
  const markers = (side: readonly (ShownPart | Gap)[]) => side.map((part) => part.kind !== 'gap' && part.marker);
  assert.deepEqual([markers(documentSide(change, 'old')), markers(documentSide(change, 'new'))], [['2.'], ['3.']]);
  assert.deepEqual(documentPairs(change).map((pair) => [markers(pair.old), markers(pair.new)]), [[['2.'], ['3.']]]);
});

test('side by side, pieces stay next to their replacement and tables stay whole', () => {
  const look = (...source: string[]) => documentPairs(parts(...source)).map((pair) => [pair.old.map(text).join(), pair.new.map(text).join()]);
  assert.deepEqual(look(' a', '-b', '+B', '+c', ' d', '-e'), [['a', 'a'], ['b', 'B'], ['', 'c'], ['d', 'd'], ['e', '']]);
  assert.deepEqual(look(' a', ' ||h', '-|x', '+|X', '+|y', ' b'), [['a', 'a'], ['h,x', 'h,X,y'], ['b', 'b']]);
  assert.deepEqual(look('-||h', '-p', '+||H', '+|x', ' ||n'), [['h', ''], ['p', 'H,x'], ['n', 'n']]);
});

test('nothing is lost on either side', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let round = 0; round < 500; round++) {
    const change = parts(...Array.from({ length: random(9) }, (_, i) => `${' -+'[random(3)]}${['', '|', '||'][random(3)]}${i}`));
    const pairs = documentPairs(change);
    for (const [side, other] of [['old', 'added'], ['new', 'removed']] as const) {
      const expected = change.filter((part) => part.change !== other).map(text);
      assert.deepEqual(pairs.flatMap((pair) => pair[side]).map(text), expected);
      assert.deepEqual(documentSide(change, side).filter(({ kind }) => kind !== 'gap').map(text), expected);
    }
  }
});

test('one version of a table has its own values, columns and line numbers', () => {
  const before = 'id,name,old\n1,Ann,x\n2,Bob,y\n3,Cid,z\n';
  const after = 'id,name\n0,New\n1,Anna\n3,Cid\n';
  const lines: Pick<DiffLine, 'kind' | 'text' | 'oldNo' | 'newNo'>[] = [
    ...before.trimEnd().split('\n').map((line, index) => ({ kind: 'removed' as const, text: line, oldNo: index + 1 })),
    ...after.trimEnd().split('\n').map((line, index) => ({ kind: 'added' as const, text: line, newNo: index + 1 })),
  ];
  const change = tableChange(readTable('a.csv', before), readTable('a.csv', after), lines);
  const look = (side: 'old' | 'new', isPaired: boolean) => {
    const { head, rows, missing } = tableSide(change, side, isPaired);
    return [head!.map((cell) => cell.text).join(), ...rows.map((row) => row && ('kind' in row ? row.text : `${row.line}: ${row.cells.map((cell) => cell.text).join()}`)), missing];
  };
  assert.deepEqual([look('old', false).includes('1 row added here'), look('new', false).includes('1 row deleted here')], [true, true]);
  assert.deepEqual(look('old', false).slice(-1), [0]);
  assert.deepEqual(look('new', false).slice(-1), [1]);
  assert.equal(look('old', false)[0], 'id,name,old');
  assert.equal(look('new', false)[0], 'id,name');
  assert.deepEqual(look('old', true).filter((row) => typeof row === 'string'), ['id,name,old', '2: 1,Ann,x', '3: 2,Bob,y', '4: 3,Cid,z']);
  assert.deepEqual(look('new', true).filter((row) => typeof row === 'string'), ['id,name', '2: 0,New', '3: 1,Anna', '4: 3,Cid']);
  assert.equal(look('old', true).length, look('new', true).length, 'rows stay next to each other');
});
