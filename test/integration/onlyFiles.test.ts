import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileStatus } from '../../src/session/view/files.ts';
import { sumUp } from '../../src/session/view/words.ts';
import { block, blocks, fn, Project } from './project.ts';

const NAMES = ['one', 'two', 'three', 'four'];

test('without rows for its blocks, a file says what they would', async (t) => {
  const project = new Project(t);
  project.write('a.ts', NAMES.map((name) => fn(name)).join(''));
  project.commit('start');
  project.write('a.ts', NAMES.map((name) => fn(name, 'changed')).join(''));
  const session = await project.open();
  const about = () => [fileStatus(session, 'a.ts'), sumUp(session, session.filterOk(blocks(session), false))];
  assert.equal(blocks(session).length, 4);
  assert.deepEqual(about(), ['needs_review', '']);

  session.saveComment(block(session, 'one()').id, 'why?');
  session.saveComment(block(session, 'two()').id, 'and this?');
  assert.deepEqual(about(), ['needs_review', '2 drafts'], 'what is still to read comes first');
  session.approve(block(session, 'three()').id);
  session.approve(block(session, 'four()').id);
  assert.deepEqual(about(), ['draft', '2 drafts']);

  await session.send(async () => {});
  assert.deepEqual(about(), ['sent', '2 sent']);

  project.edit('a.ts', 'step3("one")', 'agent("one")');
  project.edit('a.ts', 'step3("three")', 'agent("three")');
  await session.refresh();
  assert.deepEqual(about(), ['needs_review', '1 changed after your comment · 1 changed after Ok · 1 sent']);
});

test('comments give a file its status when all its code is Ok, or out of the review', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.write('a.ts', fn('one', 'changed'));
  const session = await project.open();
  session.approve(block(session, 'one()').id);
  session.saveFileDraft('a.ts', 'split it');
  assert.equal(fileStatus(session, 'a.ts'), 'draft');
  session.discardAll();

  session.saveComment(block(session, 'one()').id, 'why?');
  await session.send(async () => {});
  project.commit('agent');
  await session.refresh();
  assert.equal(session.looseThreads('a.ts').length, 1);
  assert.equal(fileStatus(session, 'a.ts'), 'sent');
});
