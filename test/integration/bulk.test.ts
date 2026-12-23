import assert from 'node:assert/strict';
import { test } from 'node:test';
import { block, blocks, fn, Project, statuses } from './project.ts';

test('several blocks are approved at once; drafts are not lost', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  project.commit('start');
  for (const name of ['one', 'two', 'three']) project.edit('a.ts', `step3("${name}")`, `x("${name}")`);
  project.write('new.ts', fn('four') + fn('five'));
  const session = await project.open();
  session.saveComment(block(session, 'one()').id, 'sent before');
  await session.send(async () => {});
  session.saveComment(block(session, 'two()').id, 'not sent');
  const before = statuses(session);

  const { approved, drafted, undo } = session.approveAll(blocks(session));
  assert.equal(drafted.length, 1);
  assert.equal(approved.length, blocks(session).length - 1);
  assert.deepEqual(statuses(session).filter((status) => !status.endsWith(':ok')), ['two():draft']);
  assert.equal(session.drafts[0]?.comment, 'not sent');

  await session.flush();
  assert.deepEqual(statuses(await project.open()), statuses(session), 'kept after a restart');

  undo();
  assert.deepEqual(statuses(session), before, 'the sent comment is back too');
});

test('undo does not touch what the agent changed meanwhile', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const { undo } = session.approveAll(blocks(session));
  project.edit('a.ts', 'x("one")', 'y("one")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():needs_review', 'two():ok']);
  undo();
  assert.deepEqual(statuses(session), ['one():needs_review', 'two():needs_review']);
});
