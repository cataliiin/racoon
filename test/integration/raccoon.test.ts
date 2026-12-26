import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RefreshStep } from '../../src/session/session.ts';
import { Nose, restOf, stepView } from '../../src/session/view/raccoonState.ts';
import { block, blocks, fn, Project } from './project.ts';

test('the raccoon tells what a refresh brought, with the real numbers', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const nose = new Nose();
  session.approve(block(session, 'one()').id);
  assert.equal(nose.sniff(session, true), 'Found 1 block to review. 1 still Ok.');
  assert.equal(restOf(session), null, 'it does not sleep while there is something to do');

  await session.refresh();
  assert.equal(nose.sniff(session, false), null, 'nothing is said when nobody asked');
  assert.equal(nose.sniff(session, true), 'Nothing new in the bin.');

  // A block that waits anyway is no more work after another edit.
  project.edit('a.ts', 'x("two")', 'y("two")');
  await session.refresh();
  assert.equal(nose.sniff(session, false), null);

  project.edit('a.ts', 'x("one")', 'y("one")');
  project.edit('a.ts', 'step3("three")', 'x("three")');
  project.write('b.ts', fn('new'));
  await session.refresh();
  assert.equal(nose.sniff(session, false), 'Found 2 fresh blocks and 1 file.');
});

test('what the user does is not news', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const nose = new Nose();
  nose.sniff(session, true);
  const { id } = block(session, 'one()');
  session.approve(id);
  assert.equal(nose.sniff(session, false), null);
  session.withdrawApproval(id);
  assert.equal(nose.sniff(session, false), null);
  await session.revert(id);
  assert.equal(nose.sniff(session, false), null);
  await session.undoRevert(session.reverted()[0]!.id);
  assert.equal(blocks(session).length, 2);
  assert.equal(nose.sniff(session, false), null);
});

test('the raccoon sleeps only when nothing is left', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  const session = await project.open();
  assert.equal(restOf(session)?.text, 'Nothing to review. The raccoon can nap.');
  project.edit('a.ts', 'step3', 'x');
  await session.refresh();
  assert.equal(restOf(session), null);
  session.approve(blocks(session)[0]!.id);
  assert.equal(restOf(session)?.text, 'All clean. The raccoon can nap.');
  const nose = new Nose();
  assert.equal(nose.sniff(session, true), null);
  assert.equal(nose.sniff(session, true), 'Nothing new in the bin.');
  session.saveFileDraft('a.ts', 'Why?');
  assert.equal(restOf(session), null, 'a comment is still left');
  session.error = 'Git failed';
  assert.equal(restOf(session), null);
  assert.equal(new Nose().sniff(session, true), null, 'no jokes about errors');
});

test('a refresh tells what it does, with the real files and functions', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const steps: RefreshStep[] = [];
  session.onStep = (step) => steps.push(step);
  await session.refresh();
  const views = steps.map((step) => stepView(step));
  const head = project.git('rev-parse', 'HEAD').slice(0, 7);
  assert.deepEqual(views.map(({ text }) => text), ['Rummaging through your diff…', 'Sniffing 1 file…', 'Digging out what changed…']);
  assert.deepEqual(views.map(({ details }) => details), [[`Comparing with commit ${head}`], ['a.ts'], ['one()', 'two()']]);
  assert.equal(stepView(steps[1]!, 1).text, 'Turning 1 file upside down…', 'other words the next time');

  session.approve(blocks(session)[0]!.id);
  steps.length = 0;
  await session.refresh();
  assert.equal(stepView(steps.at(-1)!).text, 'Washing what you already checked…');
});

test('of many files, only some are named, from all over the project', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  for (let index = 100; index < 300; index++) project.write(`f${index}.txt`, 'x\n');
  const { snapshot } = await project.open();
  const { text, details } = stepView({ kind: 'files', snapshot });
  assert.equal(text, 'Sniffing 200 files…');
  assert.deepEqual([details.length, details[0], details.at(-1)], [40, 'f100.txt', 'f295.txt']);
});
