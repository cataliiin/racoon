import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sumUp } from '../../src/session/view/words.ts';
import { block, blocks, fn, Project } from './project.ts';

const NAMES = ['one', 'two', 'three', 'four'];

test('without rows for its blocks, a file says what they would', async (t) => {
  const project = new Project(t);
  project.write('a.ts', NAMES.map((name) => fn(name)).join(''));
  project.commit('start');
  project.write('a.ts', NAMES.map((name) => fn(name, 'changed')).join(''));
  const session = await project.open();
  const about = () => sumUp(session, session.filterOk(blocks(session), false));
  assert.equal(blocks(session).length, 4);
  assert.equal(about(), '');

  session.saveComment(block(session, 'one()').id, 'why?');
  session.saveComment(block(session, 'two()').id, 'and this?');
  assert.equal(about(), '2 drafts');
  session.approve(block(session, 'three()').id);
  session.approve(block(session, 'four()').id);
  assert.equal(about(), '2 drafts');

  await session.send(async () => {});
  assert.equal(about(), '2 sent');

  project.edit('a.ts', 'step3("one")', 'agent("one")');
  project.edit('a.ts', 'step3("three")', 'agent("three")');
  await session.refresh();
  assert.equal(about(), '1 changed after your comment · 1 changed after Ok · 1 sent');
});
