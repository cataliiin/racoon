import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { currentCode } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { colorsOf, linesAround } from '../../src/session/view/around.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

const revert = async (session: ReviewSession, label: string) => {
  assert.equal(await session.revert(block(session, label).id), 'reverted');
  return session.reverted().at(-1)!;
};
const bytes = (project: Project, name: string) => readFileSync(path.join(project.root, name)).toString('latin1');

test('puts back changed, added and deleted code, byte for byte, and brings each one back', async (t) => {
  for (const eol of ['\n', '\r\n']) {
    const project = new Project(t);
    const text = (code: string) => code.replaceAll('\n', eol);
    const old = text(`${fn('one')}${fn('two')}${fn('three')}// ăî end`);
    project.write('a.ts', old);
    project.commit('start');
    project.edit('a.ts', 'step3("one")', 'x("one")');
    project.edit('a.ts', text(fn('two')), '');
    project.edit('a.ts', '// ăî end', text(`// ăî end\n${fn('four')}`));
    const agent = bytes(project, 'a.ts');
    const session = await project.open();
    const total = blocks(session).length;
    assert.equal(total, 3);
    // In every order: the places of the others move along.
    for (let round = 0; round < total; round++) {
      const ids = [];
      for (let i = 0; i < total; i++) {
        const all = blocks(session);
        const known = new Set(session.reverted().map(({ id }) => id));
        assert.equal(await session.revert(all[(round + i) % all.length]!.id), 'reverted');
        ids.push(session.reverted().find(({ id }) => !known.has(id))!.id);
        assert.equal(session.reverted().length, i + 1);
        assert.deepEqual(session.progress(), { done: i + 1, total });
      }
      assert.equal(bytes(project, 'a.ts'), Buffer.from(old).toString('latin1'));
      assert.deepEqual(blocks(session), []);
      if (round === 1) ids.reverse();
      for (const id of ids) assert.equal(await session.undoRevert(id), 'restored');
      assert.equal(bytes(project, 'a.ts'), agent);
      assert.equal(session.reverted().length, 0);
      assert.ok(statuses(session).every((status) => status.endsWith('needs_review')));
    }
  }
});

test('with line ending conversion, the file keeps its own endings', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.git('config', 'core.autocrlf', 'true');
  project.write('a.ts', fn('one').replaceAll('\n', '\r\n'));
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  await revert(session, 'one()');
  assert.equal(project.read('a.ts'), fn('one').replaceAll('\n', '\r\n'));
});

test('a new file leaves with its last block and a deleted one comes back whole', async (t) => {
  const project = new Project(t);
  project.write('old name.ts', fn('gone'));
  project.commit('start');
  unlinkSync(path.join(project.root, 'old name.ts'));
  project.write('dir/new.ts', fn('first') + fn('second'));
  const agent = project.read('dir/new.ts');
  const session = await project.open();
  const first = await revert(session, 'first()');
  assert.equal(project.read('dir/new.ts'), agent.slice(agent.indexOf('function second')) );
  const second = await revert(session, 'second()');
  assert.equal(second.kind, 'deleted');
  assert.equal(existsSync(path.join(project.root, 'dir/new.ts')), false);
  const [file] = session.snapshot.files;
  assert.equal(await session.revert(file!.blocks[0]!.id), 'reverted');
  assert.equal(project.read('old name.ts'), fn('gone'));
  assert.deepEqual(session.snapshot.files, []);
  assert.equal(session.progress().done, session.progress().total);

  const back = session.reverted('old name.ts')[0]!;
  assert.equal(await session.undoRevert(back.id), 'restored');
  assert.equal(existsSync(path.join(project.root, 'old name.ts')), false);
  assert.equal(await session.undoRevert(second.id), 'restored');
  assert.equal(await session.undoRevert(first.id), 'restored');
  assert.equal(project.read('dir/new.ts'), agent);
});

test('undo survives a restart and other edits, but never overwrites newer code', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  let session = await project.open();
  const { id, line } = await revert(session, 'one()');
  await session.flush();
  project.write('a.ts', `// above\n${project.read('a.ts')}`);
  session = await project.open();
  assert.equal(session.reverted()[0]?.line, line + 1);
  assert.equal(await session.undoRevert(id), 'restored');
  assert.match(project.read('a.ts'), /^\/\/ above[^]*x\("one"\)/);

  const again = await revert(session, 'one()');
  project.edit('a.ts', 'step3("one")', 'newer("one")');
  const now = project.read('a.ts');
  assert.equal(await session.undoRevert(again.id), 'changed');
  assert.equal(project.read('a.ts'), now);
  assert.equal(session.reverted().length, 0, 'it is no longer offered');
  assert.equal(statuses(session).includes('one():ok'), false);
});

test('a block changed since it was read is not reverted', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const { id } = block(session, 'one()');
  project.edit('a.ts', 'x(', 'y(');
  const now = project.read('a.ts');
  assert.equal(await session.revert(id), 'changed');
  assert.equal(project.read('a.ts'), now);
});

test('the draft comes back with the block, and the agent is told what was taken out', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  session.saveComment(block(session, 'one()').id, 'why?');
  session.saveComment(block(session, 'two()').id, 'rename it');
  const { id } = await revert(session, 'one()');
  assert.deepEqual(session.drafts.map((draft) => draft.comment), ['rename it']);
  assert.match(session.preview(), /Changes I removed[^]*a\.ts[^]*one\(\) \(I restored the old code\)/);
  const { file, done, total } = await panelState(session, new Highlighter(), 'a.ts');
  assert.deepEqual(file!.blocks.map(({ title, status, reverted }) => [title, status, reverted?.done ?? null]), [
    ['one()', 'ok', 'Change reverted'], ['two()', 'draft', null],
  ]);
  assert.deepEqual([done, total], [1, 2]);

  await session.undoRevert(id);
  assert.deepEqual(statuses(session), ['one():draft', 'two():draft']);
  assert.doesNotMatch(session.preview(), /Changes I removed/);
});

test('a commit closes what was reverted before it', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  await revert(session, 'one()');
  project.write('b.ts', 'x\n');
  project.commit('next');
  await session.refresh();
  assert.equal(session.reverted().length, 0);
  assert.deepEqual(session.progress(), { done: 0, total: 0 });
});

test('code written in the panel is kept as a draft and colored in its place', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const target = block(session, 'one()');
  const code = currentCode(target).join('\n');
  session.saveCode(target.id, code.replace('x(', 'mine('));
  assert.equal(session.drafts[0]?.code, code.replace('x(', 'mine('));
  session.saveCode(target.id, code);
  assert.equal(session.drafts.length, 0, 'the same code proposes nothing');
  session.saveComment(target.id, 'a word');
  session.saveCode(target.id, `${code} // more`);
  session.saveCode(target.id, code, session.drafts[0]!.id);
  assert.deepEqual([session.drafts[0]?.comment, session.drafts[0]?.code], ['a word', undefined]);
  const lines = await colorsOf(session, target, `${code}\n// a comment`);
  assert.equal(lines.length, code.split('\n').length + 1);
  assert.deepEqual(lines.at(-1), [['// a comment', 'comment']]);
});

test('a version from the panel can change lines around the block', async (t) => {
  const project = new Project(t);
  project.write('a.ts', `import a;\n\n${fn('one')}`);
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const target = block(session, 'one()');
  const code = currentCode(target).join('\n');
  const file = project.read('a.ts').split('\n').slice(0, -1);
  const around = (await linesAround(session, target, 100, 1))!;
  assert.deepEqual(around.above, file.slice(0, target.newStart - 1), 'no more than there are');
  assert.deepEqual(around.below, [file[target.newStart - 1 + target.newCount]]);
  assert.deepEqual([around.first, around.total], [target.newStart, file.length]);

  // Only the import changes; the block itself stays as it is.
  const outside = [{ line: 1, removed: ['import a;'], added: ['import a, b;'] }];
  session.saveCode(target.id, code, undefined, outside, around.version);
  const [draft] = session.drafts;
  assert.deepEqual(draft?.outside, outside);
  const message = session.preview();
  assert.match(message, /Proposed changes elsewhere in the same file[\s\S]*\+import a, b;/);
  assert.doesNotMatch(message, /Proposed code/, 'the block itself is not proposed anew');
  assert.deepEqual((await panelState(session, new Highlighter(), 'a.ts')).file!.blocks[0]!.threads[0]!.outsideFits, true);

  // The file moves on while the user is still writing: the lines are about the old one, and nothing is written over.
  project.edit('a.ts', 'import a;', '// new\nimport a;');
  await session.refresh();
  assert.ok(session.saveCode(block(session, 'one()').id, `${code} // more`, draft!.id, outside, around.version));
  assert.deepEqual(session.drafts[0]?.outside, outside, 'nothing the user wrote is lost');
  assert.deepEqual(session.outsideOf(draft!.id), []);
  const before = project.read('a.ts');
  assert.equal(await session.apply(draft!.id), 'changed');
  assert.equal(project.read('a.ts'), before);
});

test('a version with lines around the block is written whole', async (t) => {
  const project = new Project(t);
  project.write('a.ts', `import a;\n\n${fn('one')}`);
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const target = block(session, 'one()');
  const code = currentCode(target).join('\n').replace('x(', 'mine(');
  session.saveCode(target.id, code, undefined, [{ line: 1, removed: ['import a;'], added: ['import a, b;'] }], target.newBlob);
  assert.notEqual(await session.apply(session.drafts[0]!.id), 'changed');
  assert.match(project.read('a.ts'), /^import a, b;\n[\s\S]*mine\(/);
});
