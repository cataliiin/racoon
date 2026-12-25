import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { requestsText } from '../../src/session/view/words.ts';
import type { BlockView } from '../../src/shared/protocol.ts';
import { block, fn, Project } from './project.ts';

const NAMES = ['one', 'two', 'three', 'four'];

async function changed(t: TestContext): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write('a.ts', NAMES.map((name) => fn(name)).join(''));
  project.commit('start');
  for (const name of NAMES) project.edit('a.ts', `step3("${name}")`, `first("${name}")`);
  return { project, session: await project.open() };
}

async function view(session: ReviewSession, label: string, path = 'a.ts'): Promise<BlockView> {
  const { id } = block(session, label);
  return (await panelState(session, new Highlighter(), path)).file!.blocks.find((item) => item.id === id)!;
}

/** The lines that are not context, as `sign:number:text`. */
const lines = ({ news }: BlockView) => news?.lines && news.lines.filter(({ kind }) => kind !== 'context' && kind !== 'gap')
  .map(({ kind, newNo, spans }) => `${kind === 'added' ? `+${newNo}` : '-'}:${spans.map(([text]) => text).join('').trim()}`);

const send = (session: ReviewSession, ignored?: 'resend' | 'drop') => {
  let text = '';
  return session.send(async (message) => { text = message; }, ignored).then(() => text);
};

const ask = (session: ReviewSession, label: string, comment: string) => session.saveComment(block(session, label).id, comment);

test('a block that changed after a comment shows only what is new', async (t) => {
  const { project, session } = await changed(t);
  ask(session, 'two()', 'handle errors');
  ask(session, 'three()', 'rename it');
  await send(session);
  assert.equal((await view(session, 'two()')).news, null, 'nothing is new yet');
  assert.equal(requestsText(session), '0 of 2 open requests changed');

  project.edit('a.ts', '  step4("two");', '  step4("two");\n  retry("two");');
  await session.refresh();
  const two = await view(session, 'two()');
  assert.equal(two.news?.text, 'Changed after your comment');
  const number = project.read('a.ts').split('\n').findIndex((line) => line.includes('retry')) + 1;
  assert.deepEqual(lines(two), [`+${number}:retry("two");`], 'the change from before the comment is left out');
  assert.equal(two.status, 'needs_review');
  assert.deepEqual([two.threads[0]!.number, two.threads[0]!.changed], [1, true]);
  assert.equal((await view(session, 'one()')).news, null, 'never decided, so it stays a plain block');
  assert.equal(requestsText(session), '1 of 2 open requests changed');
});

test('a block that changed after Ok shows only what is new, also after a restart', async (t) => {
  const { project, session } = await changed(t);
  session.approveAll([block(session, 'one()'), block(session, 'two()')]);
  await session.flush();
  // Outside the lines of the block, but close enough to become a part of it.
  project.edit('a.ts', 'step6("two")', 'other("two")');
  const again = await project.open();
  const two = await view(again, 'two()');
  assert.equal(two.news?.text, 'Changed after Ok');
  assert.deepEqual(lines(two)?.map((line) => line.replace(/\d+/, '')), ['-:step("two");', '+:other("two");']);
  assert.equal(again.status(block(again, 'one()')), 'ok');
  assert.equal((await view(again, 'one()')).news, null);

  // Read and Ok once more, that version is the one to start from.
  again.approve(two.id);
  project.edit('a.ts', 'other("two")', 'last("two")');
  await again.refresh();
  assert.deepEqual(lines(await view(again, 'two()'))?.length, 2);
  assert.match(lines(await view(again, 'two()'))![0]!, /other/);
});

test('the numbers of the answers are those of the last message only', async (t) => {
  const { project, session } = await changed(t);
  ask(session, 'one()', 'first');
  ask(session, 'two()', 'second');
  assert.match(await send(session), /## 2\. `a\.ts` · two\(\)/);
  const number = (label: string) => session.threadsOf(block(session, label)).map((thread) => thread.number);
  assert.deepEqual([number('one()'), number('two()')], [[1], [2]]);
  session.takeBack();
  assert.deepEqual([number('one()'), number('two()')], [[undefined], [undefined]]);
  await send(session);
  project.edit('a.ts', 'first("two")', 'done("two")');
  await session.refresh();
  ask(session, 'two()', 'still wrong');
  await send(session, 'resend');
  assert.deepEqual([number('one()'), number('two()')], [[1], [2]]);
});

test('a new comment on a changed block takes the earlier request along', async (t) => {
  const { project, session } = await changed(t);
  ask(session, 'two()', 'handle errors');
  await send(session);
  assert.doesNotMatch(session.preview(), /asked before/);
  project.edit('a.ts', 'first("two")', 'second("two")');
  await session.refresh();
  ask(session, 'two()', 'also log them');
  assert.match(session.preview(), /\*\*I asked before:\*\* handle errors\n\n\*\*Comment:\*\* also log them/);
  assert.deepEqual(lines(await view(session, 'two()'))?.length, 2, 'what is new stays in sight while writing');
  await send(session);
  assert.equal((await view(session, 'two()')).news, null);
  assert.equal(requestsText(session), '0 of 1 open request changed');

  // Taken back, nothing is said twice.
  session.takeBack();
  assert.equal(session.preview().match(/handle errors/g)?.length, 1);
  await send(session);

  project.edit('a.ts', 'second("two")', 'third("two")');
  await session.refresh();
  assert.match(lines(await view(session, 'two()'))![0]!, /second/, 'compared with the last comment, not the first');
  ask(session, 'two()', 'and test it');
  assert.match(session.preview(), /\*\*I asked before:\*\*\n- handle errors\n- also log them\n\n\*\*Comment:\*\* and test it/);
  await send(session);
  assert.deepEqual((await view(session, 'two()')).threads.map(({ comment, earlier }) => [comment, earlier]),
    [['and test it', ['handle errors', 'also log them']]], 'the card has them all, in order');
});

test('Ok closes a request, and taking the Ok back opens it again', async (t) => {
  const { project, session } = await changed(t);
  ask(session, 'two()', 'handle errors');
  await send(session);
  project.edit('a.ts', 'first("two")', 'second("two")');
  await session.refresh();
  session.approve(block(session, 'two()').id);
  assert.equal(requestsText(session), null);
  session.withdrawApproval(block(session, 'two()').id);
  const two = await view(session, 'two()');
  assert.deepEqual([two.threads[0]?.comment, two.news?.text, lines(two)?.length], ['handle errors', 'Changed after your comment', 2]);

  // The same for what had changed after an earlier Ok.
  const three = () => block(session, 'three()');
  session.approve(three().id);
  project.edit('a.ts', 'first("three")', 'second("three")');
  await session.refresh();
  session.approveAll([three()]).undo();
  assert.deepEqual([(await view(session, 'three()')).news?.text, lines(await view(session, 'three()'))?.length], ['Changed after Ok', 2]);
});

test('without certainty the whole change is shown', async (t) => {
  const project = new Project(t);
  const text = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const write = (edits: Record<number, string>) =>
    project.write('a.txt', `${text.map((line, index) => edits[index + 1] ?? line).join('\n')}\n`);
  write({});
  project.commit('start');
  write({ 5: 'five', 20: 'twenty' });
  const session = await project.open();
  const [first, second] = session.findFile('a.txt')!.blocks;
  session.saveComment(first!.id, 'why?');
  session.approve(second!.id);
  await send(session);
  // Everything in between changes, so both blocks become one.
  write(Object.fromEntries(text.map((_, index) => [index + 1, `new ${index + 1}`]).slice(4, 20)));
  await session.refresh();
  const { file } = await panelState(session, new Highlighter(), 'a.txt');
  assert.equal(file!.blocks.length, 1);
  assert.equal(file!.blocks[0]!.news?.lines ?? null, null);
  assert.ok(file!.blocks[0]!.lines.length > 0);
});

test('a block that got smaller is compared over the lines it had', async (t) => {
  const project = new Project(t);
  const text = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
  const write = (edits: Record<number, string>) =>
    project.write('a.txt', `${text.map((line, index) => edits[index + 1] ?? line).join('\n')}\n`);
  write({});
  project.commit('start');
  write({ 10: 'ten', 11: 'eleven', 12: 'twelve' });
  const session = await project.open();
  session.saveComment(session.findFile('a.txt')!.blocks[0]!.id, 'not line 12');
  await send(session);
  write({ 10: 'ten', 11: 'eleven' });
  await session.refresh();
  const { file } = await panelState(session, new Highlighter(), 'a.txt');
  assert.deepEqual(lines(file!.blocks[0]!), ['-:twelve', '+12:line 12']);
});

test('sections of a new file are compared by their name', async (t) => {
  const project = new Project(t);
  project.write('z.ts', 'const z = 1;\n');
  project.commit('start');
  project.write('a.ts', NAMES.map((name) => fn(name)).join(''));
  const session = await project.open();
  ask(session, 'two()', 'shorter');
  session.approveAll([block(session, 'one()'), block(session, 'three()')]);
  await send(session);
  project.edit('a.ts', '  step1("two");\n', '');
  project.edit('a.ts', 'step1("three")', 'other("three")');
  await session.refresh();
  assert.deepEqual(lines(await view(session, 'two()')), ['-:step1("two");']);
  assert.equal((await view(session, 'three()')).news?.text, 'Changed after Ok');
  assert.equal((await view(session, 'three()')).news?.lines?.some(({ kind }) => kind === 'gap'), true, 'what stayed the same is left out');
});

test('answers come first, each of them once', async (t) => {
  const { project, session } = await changed(t);
  ask(session, 'two()', 'x');
  ask(session, 'four()', 'y');
  await send(session);
  assert.equal(session.nextAnswer(), undefined);
  project.edit('a.ts', 'first("two")', 'second("two")');
  project.edit('a.ts', 'first("four")', 'second("four")');
  await session.refresh();
  const id = (label: string) => block(session, label).id;
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).hasAnswers, true);
  assert.equal(session.nextToReview()?.id, id('two()'));
  session.visit(id('two()'));
  assert.equal(session.nextToReview(id('two()'))?.id, id('four()'));
  session.visit(id('four()'));
  assert.equal(session.nextAnswer(id('four()')), undefined);
  assert.equal(session.nextToReview(id('four()'))?.id, id('one()'), 'then the rest, in order');
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).hasAnswers, false);
});

test('a committed change leaves nothing to compare with', async (t) => {
  const { project, session } = await changed(t);
  session.approveAll([block(session, 'two()')]);
  project.commit('done');
  await session.refresh();
  project.edit('a.ts', 'first("two")', 'second("two")');
  await session.refresh();
  assert.equal((await view(session, 'two()')).news, null, 'the review starts from the commit');
});
