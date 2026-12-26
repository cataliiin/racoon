import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { allBlocks } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { fileNextTo } from '../../src/session/view/files.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { amountOf, fileChangeOf } from '../../src/session/view/words.ts';
import { fn, Project } from './project.ts';

const NAMES = ['one', 'two', 'three', 'four', 'five'];

async function withNewFile(t: TestContext): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write('z.ts', fn('z'));
  project.commit('start');
  project.write('a.ts', NAMES.map((name) => fn(name)).join('\n'));
  project.edit('z.ts', 'step3("z")', 'other("z")');
  return { project, session: await project.open() };
}

const parts = (session: ReviewSession) => session.findFile('a.ts')!.blocks;
const statuses = (session: ReviewSession) => parts(session).map((part) => session.status(part));

test('a new file counts once and is Ok as a whole', async (t) => {
  const { session } = await withNewFile(t);
  assert.equal(parts(session).length, 5);
  assert.deepEqual(session.progress(), { done: 0, total: 2 });
  assert.equal(session.stopsIn(session.findFile('a.ts')!, false).length, 5, 'the keys go through its blocks');
  assert.equal(amountOf(session, allBlocks(session.snapshot)), '1 block and 1 file');
  assert.equal(fileChangeOf(session.findFile('a.ts')!), 'new file');
  assert.equal(fileChangeOf(session.findFile('z.ts')!), '');
  const { file } = await panelState(session, new Highlighter(), 'a.ts');
  assert.equal(file?.onePiece, 'new');
  assert.equal((await panelState(session, new Highlighter(), 'z.ts')).file?.onePiece, null);

  const { undo } = session.approveAll(session.toApprove(parts(session)[2]!));
  assert.equal(session.pieceStatus(parts(session)[0]!), 'ok');
  assert.deepEqual(session.progress(), { done: 1, total: 2 });
  assert.equal(fileNextTo(session, 'z.ts', -1, false), null);
  undo();
  assert.deepEqual(session.progress(), { done: 0, total: 2 });
});

test('after Ok only the parts that changed come back', async (t) => {
  const { project, session } = await withNewFile(t);
  session.approveAll(session.toApprove(parts(session)[0]!));
  project.edit('a.ts', 'step3("four")', 'agentWork("four")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['ok', 'ok', 'ok', 'needs_review', 'ok']);
  assert.deepEqual(session.progress(), { done: 0, total: 2 });
  assert.deepEqual(session.stopsIn(session.findFile('a.ts')!, false).map(({ label }) => label), ['four()']);
});

test('Ok leaves the commented parts open until nothing else is left to read', async (t) => {
  const { session } = await withNewFile(t);
  const [first, second] = parts(session);
  session.saveComment(first!.id, 'use a map');
  session.saveComment(second!.id, 'rename it');
  assert.match(session.preview(), /`a\.ts` · one\(\) · whole block, lines 1-[^]*`a\.ts` · two\(\)/);
  session.approveAll(session.toApprove(first!));
  assert.deepEqual(statuses(session), ['draft', 'draft', 'ok', 'ok', 'ok']);
  assert.deepEqual(session.toApprove(first!), [], 'a draft is never dropped by it');

  await session.send(async () => {});
  assert.deepEqual(statuses(session), ['sent', 'sent', 'ok', 'ok', 'ok']);
  session.approveAll(session.toApprove(first!));
  assert.deepEqual(session.progress(), { done: 1, total: 2 });
});

test('a new file is deleted as a whole and comes back with its comments', async (t) => {
  const { project, session } = await withNewFile(t);
  const content = project.read('a.ts');
  session.saveComment(parts(session)[1]!.id, 'why?');
  assert.equal(await session.deleteNewFile('a.ts'), 'reverted');
  assert.equal(existsSync(path.join(project.root, 'a.ts')), false);
  assert.equal(session.drafts.length, 0);
  assert.deepEqual(session.progress(), { done: 1, total: 2 });

  const [gone] = session.reverted('a.ts');
  assert.equal(await session.undoRevert(gone!.id), 'restored');
  assert.equal(project.read('a.ts'), content);
  assert.equal(session.blockOf(session.drafts[0]!)?.label, 'two()');
  assert.equal(await session.deleteNewFile('z.ts'), 'changed', 'only new files');
});
