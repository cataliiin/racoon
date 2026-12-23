import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReviewSession } from '../../src/session/session.ts';
import { listedPaths } from '../../src/session/viewModel.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

async function send(session: ReviewSession, ignored?: 'resend' | 'drop') {
  let clipboard = '';
  const result = await session.send(async (message) => void (clipboard = message), ignored);
  return { result, clipboard };
}

async function start(t: TestContext) {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.write('b.ts', fn('other'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  project.edit('b.ts', 'step3', 'x');
  return { project, session: await project.open() };
}

test('a comment on a file leaves its blocks alone and goes first in the message', async (t) => {
  const { session } = await start(t);
  session.approve(block(session, 'one()').id);
  session.approve(block(session, 'other()').id);
  session.saveDraft(block(session, 'two()').id, { comment: 'on two', mode: 'exact' });
  assert.equal(session.saveFileDraft('a.ts', 'split this file'), true);
  assert.deepEqual(statuses(session), ['one():ok', 'two():draft', 'other():ok']);

  const { clipboard, result } = await send(session);
  assert.equal(result.kind === 'sent' && result.count, 2);
  assert.match(clipboard, /^## 1\. `a\.ts` · whole file\n\n\*\*Comment:\*\* split this file\n\n## 2\. `a\.ts` · two\(\)/);
  // Not a contradiction: the comment may ask for changes in verified blocks.
  assert.match(clipboard, /- `a\.ts`: one\(\) \(unless my comment on the whole file requires it\)\n- `b\.ts` \(all changes\)\n/);
  assert.equal(session.fileThreads('a.ts')[0]?.state, 'sent');
});

test('there is one draft per file; emptying it removes it', async (t) => {
  const { session } = await start(t);
  session.saveFileDraft('a.ts', 's');
  // Typed before the panel has learned the id of the draft.
  session.saveFileDraft('a.ts', 'sp');
  assert.deepEqual(session.drafts.map((draft) => draft.comment), ['sp']);
  session.saveFileDraft('a.ts', ' ');
  assert.equal(session.drafts.length, 0);
  assert.equal(session.saveFileDraft('missing.ts', 'x'), false);
});

test('an unanswered file comment is asked about; an answered one is not', async (t) => {
  const { project, session } = await start(t);
  session.saveFileDraft('a.ts', 'add tests');
  await send(session);
  session.saveFileDraft('b.ts', 'rename');
  assert.equal((await send(session)).result.kind, 'ignored');
  assert.match((await send(session, 'resend')).clipboard, /add tests[\s\S]*rename/);

  project.edit('a.ts', 'x("two")', 'y("two")');
  project.edit('b.ts', 'x(', 'y(');
  await session.refresh();
  assert.equal(session.changedSince(session.fileThreads('a.ts')[0]!), true);
  session.saveDraft(blocks(session)[0]!.id, { comment: 'next', mode: 'exact' });
  assert.equal((await send(session)).result.kind, 'sent');
  assert.equal(session.fileThreads().length, 0, 'history lasts one round');
});

test('a file comment survives a rename, a commit and a restart', async (t) => {
  const { project, session } = await start(t);
  session.saveFileDraft('a.ts', 'keep me');
  project.git('mv', 'a.ts', 'c.ts');
  await session.refresh();
  assert.equal(session.fileThreads('c.ts').length, 1);
  project.commit('agent');
  await session.refresh();
  assert.deepEqual(listedPaths(session), ['c.ts'], 'still listed without changes');
  await session.flush();
  const again = await project.open();
  assert.equal(again.fileThreads('c.ts')[0]?.comment, 'keep me');
  assert.match(again.preview(), /^## 1\. `c\.ts` · whole file\n\n\*\*Comment:\*\* keep me/);
});

test('sending a file comment again joins the draft being written', async (t) => {
  const { session } = await start(t);
  session.saveFileDraft('a.ts', 'first');
  await send(session);
  session.saveFileDraft('a.ts', 'second');
  session.resend(session.fileThreads('a.ts').find((thread) => thread.state === 'sent')!.id);
  assert.deepEqual(session.fileThreads('a.ts').map((thread) => thread.comment), ['first\n\nsecond']);
});
