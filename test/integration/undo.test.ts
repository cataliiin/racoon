import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { OutsideChange } from '../../src/core/edits/proposal.ts';
import { currentCode } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

/** The agent changed one() and two(); the user reads them. */
async function start(t: TestContext) {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  return { project, session: await project.open(), agent: project.read('a.ts') };
}

async function write(
  session: ReviewSession, label: string, change: (code: string) => string, comment = '', outside: OutsideChange[] = [],
): Promise<void> {
  const target = block(session, label);
  const code = change(currentCode(target).join('\n'));
  session.saveDraft(target.id, { comment, code, outside });
  assert.equal(await session.apply(session.drafts[0]!.id), 'applied');
}

const ownOf = (session: ReviewSession, label: string) => session.ownOf(block(session, label))!;

test('undo puts back the code from before the edit, to be read again', async (t) => {
  const { project, session, agent } = await start(t);
  await write(session, 'one()', (code) => code.replace('x(', 'a();\n  b('));
  await session.flush();
  // It still works after VS Code was closed.
  const later = await project.open();
  assert.deepEqual(statuses(later), ['one():ok', 'two():needs_review']);
  assert.match(ownOf(later, 'one()').edit!.change.added.join('\n'), /x\("one"\)/);
  assert.equal(await later.undoEdit(ownOf(later, 'one()')), 'restored');
  assert.equal(project.read('a.ts'), agent);
  assert.deepEqual(statuses(later), ['one():needs_review', 'two():needs_review']);
  assert.equal(later.isOwn(block(later, 'one()')), false);
});

test('undo keeps the comment, about the restored code', async (t) => {
  const { session } = await start(t);
  await write(session, 'one()', (code) => code.replace('x(', 'mine('), 'why x?');
  await session.undoEdit(ownOf(session, 'one()'));
  assert.equal(session.drafts[0]?.comment, 'why x?');
  assert.equal(session.blockOf(session.drafts[0]!)?.label, 'one()');
  assert.doesNotMatch(session.preview(), /I changed this code myself/);
  assert.match(session.preview(), /x\("one"\)/);
});

test('undo goes back one edit at a time', async (t) => {
  const { project, session, agent } = await start(t);
  await write(session, 'one()', (code) => code.replace('x(', 'first('));
  const first = project.read('a.ts');
  await write(session, 'one()', (code) => code.replace('first(', 'second('));
  await session.undoEdit(ownOf(session, 'one()'));
  assert.equal(project.read('a.ts'), first);
  assert.ok(session.isOwn(block(session, 'one()')));
  await session.undoEdit(ownOf(session, 'one()'));
  assert.equal(project.read('a.ts'), agent);
});

test('undo takes the changes made elsewhere along, on both sides', async (t) => {
  const { project, session, agent } = await start(t);
  const end = agent.split('\n').length;
  await write(session, 'two()', (code) => code.replace('x(', 'a();\n  b('), '', [
    { line: 1, removed: [], added: ['// top', '// top 2'] },
    { line: end, removed: [], added: ['// end'] },
  ]);
  assert.match(project.read('a.ts'), /^\/\/ top[\s\S]*b\([\s\S]*\/\/ end/);
  assert.equal(await session.undoEdit(ownOf(session, 'two()')), 'restored');
  assert.equal(project.read('a.ts'), agent);
});

test('undo after the agent changed another part of the file leaves that part alone', async (t) => {
  const { project, session } = await start(t);
  await write(session, 'two()', (code) => code.replace('x(', 'mine('));
  project.write('a.ts', `// agent\n${project.read('a.ts')}`);
  await session.refresh();
  const expected = project.read('a.ts').replace('mine(', 'x(');
  assert.equal(await session.undoEdit(ownOf(session, 'two()')), 'restored');
  assert.equal(project.read('a.ts'), expected);
});

test('undo never overwrites code changed since', async (t) => {
  const { project, session } = await start(t);
  await write(session, 'one()', (code) => code.replace('x(', 'mine('));
  const own = ownOf(session, 'one()');
  project.edit('a.ts', 'mine(', 'agent(');
  const content = project.read('a.ts');
  assert.equal(await session.undoEdit(own), 'changed');
  assert.equal(project.read('a.ts'), content);
});

test('an edit that brings back the old code can be undone too', async (t) => {
  const { project, session, agent } = await start(t);
  const target = block(session, 'one()');
  const code = currentCode(target).join('\n').replace('x(', 'step3(');
  session.saveDraft(target.id, { comment: '', code });
  let own;
  await session.apply(session.drafts[0]!.id, (adopted) => {
    assert.equal(adopted.block, null);
    own = adopted.own;
  });
  assert.deepEqual(blocks(session).map((item) => item.label), ['two()']);
  assert.equal(await session.undoEdit(own!), 'restored');
  assert.equal(project.read('a.ts'), agent);
});

test('a deleted block comes back, with CRLF', async (t) => {
  const project = new Project(t);
  project.write('a.txt', 'a\r\nb\r\nc');
  project.commit('start');
  project.write('a.txt', 'a\r\nB\r\nc');
  const session = await project.open();
  session.saveDraft(blocks(session)[0]!.id, { comment: '', code: '' });
  await session.apply(session.drafts[0]!.id);
  assert.equal(project.read('a.txt'), '');
  await session.undoEdit(session.ownOf(blocks(session)[0]!)!);
  assert.equal(project.read('a.txt').trimEnd(), 'a\r\nB\r\nc');
});

test('a block deleted with a line on each side of it comes back in the same order', async (t) => {
  const project = new Project(t);
  project.write('a.txt', 'above\n1\n2\n3\n4\nold\n5\n6\n7\n8\nbelow\n');
  project.commit('start');
  project.edit('a.txt', 'old', 'new');
  const session = await project.open();
  const [target] = blocks(session);
  const agent = project.read('a.txt');
  const lines = agent.split('\n');
  const [first, last] = [target!.newStart, target!.newStart + target!.newCount - 1];
  const next = (line: number): OutsideChange => ({ line, removed: [lines[line - 1]!], added: [] });
  session.saveDraft(target!.id, { comment: '', code: '', outside: [next(first - 1), next(last + 1)] });
  let own;
  await session.apply(session.drafts[0]!.id, (adopted) => (own = adopted.own));
  assert.equal(project.read('a.txt'), [...lines.slice(0, first - 2), ...lines.slice(last + 1)].join('\n'));
  assert.equal(await session.undoEdit(own!), 'restored');
  assert.equal(project.read('a.txt'), agent);
});
