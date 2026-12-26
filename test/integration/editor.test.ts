import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { placeBlocks, removedRuns } from '../../src/core/edits/placeBlocks.ts';
import { block, fn, Project } from './project.ts';

async function changed(t: TestContext) {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  project.commit('start');
  for (const name of ['one', 'two', 'three']) project.edit('a.ts', `step3("${name}")`, `x("${name}")`);
  const session = await project.open();
  const place = (text: string) =>
    placeBlocks(session.findFile('a.ts')!.blocks, text.split('\n')).map((item) => [
      item.block.label, item.start + 1, item.count,
    ]);
  return { project, session, place };
}

test('blocks are where the list says when the file is saved', async (t) => {
  const { project, session, place } = await changed(t);
  const expected = session.findFile('a.ts')!.blocks.map((b) => [b.label, b.newStart, b.newCount]);
  assert.equal(expected.length, 3);
  assert.deepEqual(place(project.read('a.ts')), expected);
  assert.deepEqual(place(project.read('a.ts').replaceAll('\n', '\r\n')), expected);
});

test('blocks follow unsaved edits, and edited ones are left out', async (t) => {
  const { project, session, place } = await changed(t);
  const [one, , three] = session.findFile('a.ts')!.blocks;
  const text = project.read('a.ts').replace('x("two")', 'typing("two")\n  more()');
  assert.deepEqual(place(`// new\n\n${text}`), [
    ['one()', one!.newStart + 2, one!.newCount],
    ['three()', three!.newStart + 3, three!.newCount],
  ]);
  assert.deepEqual(place(''), []);
});

test('equal blocks are not mistaken for each other', async (t) => {
  const project = new Project(t);
  const body = Array.from({ length: 70 }, (_, i) => `  step${i}();`).join('\n');
  const code = `function one() {\n${body}\n}\n\nfunction two() {\n${body}\n}\n`;
  project.write('a.ts', code);
  project.commit('start');
  project.write('a.ts', code.replaceAll('step9()', 'x()'));
  const session = await project.open();
  const { blocks } = session.findFile('a.ts')!;
  assert.equal(blocks[0]!.fingerprint, blocks[1]!.fingerprint);
  // The first one is being edited: the second must keep its own place.
  const text = project.read('a.ts').replace('x();', 'x();\n  typing');
  assert.deepEqual(
    placeBlocks(blocks, text.split('\n')).map((item) => [item.block.label, item.start + 1]),
    [['two()', blocks[1]!.newStart + 1]],
  );
});

test('deleted lines are shown where they were', async (t) => {
  const { project, session } = await changed(t);
  project.edit('a.ts', '  step5("two");\n', '');
  await session.refresh();
  const target = block(session, 'two()');
  const current = target.lines.filter((line) => line.kind !== 'removed');
  assert.deepEqual(
    removedRuns(target).map((run) => [run.lines, current[run.offset]?.text]),
    [[['  step3("two");'], '  x("two");'], [['  step5("two");'], '  step6("two");']],
  );
});

test('a deletion is where its lines were, and moves with the blocks next to it', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('gone') + fn('two'));
  project.commit('start');
  project.write('a.ts', fn('one') + fn('two').replace('step3', 'x'));
  const { blocks } = (await project.open()).findFile('a.ts')!;
  const place = (text: string) => placeBlocks(blocks, text.split('\n')).map(({ block, start, count }) => [block.label, start, count]);
  const text = project.read('a.ts');
  assert.deepEqual(place(text), [['gone()', 12, 0], ['two()', 12, 11]]);
  assert.deepEqual(place(`// new\n\n${text}`), [['gone()', 14, 0], ['two()', 14, 11]]);
});
