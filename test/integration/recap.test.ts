import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReviewSession } from '../../src/session/session.ts';
import { currentCode } from '../../src/core/types.ts';
import { recapState } from '../../src/session/view/recapState.ts';
import { block, fn, Project } from './project.ts';

async function start(t: TestContext): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  project.commit('start');
  for (const name of ['one', 'two', 'three']) project.edit('a.ts', `step3("${name}")`, `x("${name}")`);
  return { project, session: await project.open() };
}
const send = async (session: ReviewSession, ignored?: 'resend' | 'drop') => {
  let text = '';
  const result = await session.send(async (message) => void (text = message), ignored);
  return { result, text };
};

test('a held draft stays out of the message and is still there after sending', async (t) => {
  const { project, session } = await start(t);
  session.saveComment(block(session, 'one()').id, 'first');
  session.saveComment(block(session, 'two()').id, 'second');
  const held = session.drafts[1]!;
  session.hold(held.id, true);
  assert.equal(recapState(session).message, session.preview());
  assert.deepEqual(recapState(session).items.map((item) => [item.subject, item.held]), [['Whole block · one()', false], ['Whole block · two()', true]]);

  const { text, result } = await send(session);
  assert.equal(result.kind === 'sent' && result.count, 1);
  assert.match(text, /first/);
  assert.doesNotMatch(text, /second/);
  await session.flush();
  const again = await project.open();
  assert.deepEqual(again.drafts.map((draft) => [draft.comment, draft.held]), [['second', true]]);
  assert.equal(again.lastSent?.text, text);
  assert.equal((await send(again, 'drop')).result.kind, 'nothing');
});

test('the form of the message can be chosen', async (t) => {
  const { session } = await start(t);
  session.approve(block(session, 'three()').id);
  session.saveComment(block(session, 'one()').id, 'first');
  session.saveDraft(block(session, 'two()').id, { comment: '', code: '' });
  session.setForm({ note: 'Run the tests.' });
  assert.match(session.preview(), /^These are my review comments[^\n]*\n\n## For all changes\n\nRun the tests\.\n\n## 1\. `a\.ts` · one\(\)/);

  session.setForm({ code: false, verified: false, reply: false });
  const text = session.preview();
  assert.doesNotMatch(text, /x\("one"\)|Already verified|say briefly/);
  assert.match(text, /x\("two"\)[\s\S]*delete the code above/, 'what has to be deleted is always quoted');
});

test('the note goes away once sent, unless it is kept', async (t) => {
  const { project, session } = await start(t);
  session.setForm({ note: 'Only this time.' });
  assert.equal((await send(session)).result.kind, 'sent', 'a note is enough for a message');
  assert.equal(session.form.note, '');
  session.setForm({ note: 'Every time.' }, true);
  await send(session);
  await session.flush();
  assert.equal((await project.open()).form.note, 'Every time.');
});

test('a message can be taken back, with everything it replaced', async (t) => {
  const { project, session } = await start(t);
  session.saveComment(block(session, 'one()').id, 'round one');
  await send(session);
  project.edit('a.ts', 'x("one")', 'y("one")');
  await session.refresh();
  session.saveComment(block(session, 'two()').id, 'round two');
  session.saveComment(block(session, 'three()').id, 'also');
  session.setForm({ note: 'note' });
  const { text } = await send(session);
  assert.equal(session.threadsOf(block(session, 'one()')).length, 0, 'history lasts one round');
  // Written after sending, and approved after sending.
  session.saveComment(block(session, 'two()').id, 'newer');
  session.approve(block(session, 'three()').id);

  assert.ok(session.canTakeBack);
  session.takeBack();
  assert.ok(!session.canTakeBack);
  assert.deepEqual(session.drafts.map((draft) => draft.comment), ['round two\n\nnewer']);
  assert.equal(session.threadsOf(block(session, 'one()'))[0]?.state, 'sent');
  assert.equal(session.status(block(session, 'three()')), 'ok');
  assert.equal(session.form.note, 'note');
  assert.notEqual(session.lastSent?.text, text);
});

test('any draft can be edited from the recap, whatever it is about', async (t) => {
  const { project, session } = await start(t);
  session.saveComment(block(session, 'one()').id, 'a block');
  session.saveFileDraft('a.ts', 'a file');
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  await session.refresh();
  const { items } = recapState(session);
  assert.deepEqual(items.map((item) => [item.subject, item.blockId]).sort(), [['Whole block · one()', null], ['Whole file', null]]);
  for (const item of items) session.editDraft(item.id, `${item.comment}, edited`);
  assert.deepEqual(session.drafts.map((draft) => draft.comment).sort(), ['a block, edited', 'a file, edited']);
});

test('the page shows the proposed code as the text does', async (t) => {
  const { session } = await start(t);
  const target = block(session, 'one()');
  const code = currentCode(target);
  const proposed = [...code.slice(0, 2), '  mine();', ...code.slice(3)];
  // Most of the code stays, so only one diff is needed.
  const diff = [...code.slice(0, 2).map((line) => ` ${line}`), `-${code[2]}`, '+  mine();', ...code.slice(3).map((line) => ` ${line}`)].join('\n');
  session.saveDraft(target.id, { comment: '', code: proposed.join('\n') });
  const shown = () => recapState(session).parts.flatMap((part) => (part.kind === 'code'
    ? [[part.role, part.lines.map(({ spans }) => spans.map(([text]) => text).join('')).join('\n'), part.lines.filter(({ kind }) => kind !== 'context').length]] : []));
  assert.deepEqual(shown(), [['proposed', diff, 2]]);
  await session.setForm({ code: false });
  assert.deepEqual(shown(), [['proposed', diff, 2]]);
  session.saveDraft(target.id, { comment: '', code: 'mine();' });
  assert.deepEqual(shown(), [['proposed', 'mine();', 1]], 'another version altogether is sent whole');
  session.saveDraft(target.id, { comment: '', code: '' });
  assert.deepEqual(shown(), [['current', code.join('\n'), 0]], 'what to delete is always said');
});

test('all drafts can be deleted at once, and brought back', async (t) => {
  const { session } = await start(t);
  session.saveComment(block(session, 'one()').id, 'first');
  session.saveComment(block(session, 'two()').id, 'second');
  session.saveFileDraft('a.ts', 'a file');
  session.hold(session.drafts[1]!.id, true);
  const before = structuredClone(session.drafts);
  const deleted = session.discardAll();
  assert.equal(session.drafts.length, 0);
  assert.equal(session.status(block(session, 'one()')), 'needs_review');
  assert.ok(deleted.every((thread) => session.restoreDraft(thread)));
  assert.deepEqual(session.drafts, before);
});

test('what is saved for later is shown whole, and only there', async (t) => {
  const { session } = await start(t);
  const target = block(session, 'two()');
  session.saveComment(block(session, 'one()').id, 'now');
  session.saveDraft(target.id, { comment: 'later', code: 'mine();' });
  session.hold(session.drafts[1]!.id, true);
  await session.setForm({ code: false });
  const { parts, later, items } = recapState(session);
  const about = (list: typeof parts) => list.flatMap((part) => (part.kind === 'heading' && part.threadId ? [part.threadId] : []));
  assert.deepEqual(about(parts), [items.find((item) => !item.held)!.id]);
  assert.deepEqual(about(later), [items.find((item) => item.held)!.id]);
  assert.deepEqual(later.map((part) => (part.kind === 'code' ? part.role : part.kind)), ['heading', 'comment', 'change', 'proposed']);
});
