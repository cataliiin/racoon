import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Store } from '../../src/session/store.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

function approveAll(session: Awaited<ReturnType<Project['open']>>): void {
  for (const item of blocks(session)) assert.equal(session.approve(item.id), true);
}

test('after a change only the changed block has to be read again', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('zero') + fn('one') + fn('two') + fn('three'));
  project.commit('start');
  for (const name of ['one', 'two', 'three']) {
    project.edit('a.ts', `step3("${name}")`, `x("${name}")`);
  }
  const session = await project.open();
  approveAll(session);
  project.edit('a.ts', 'x("two")', 'y("two")');
  // Lines added above move the blocks, their text and place stay the same.
  project.edit('a.ts', 'function zero', '// note\nfunction zero');
  await session.refresh();
  assert.deepEqual(statuses(session), [
    'zero():needs_review', 'one():ok', 'two():needs_review', 'three():ok',
  ]);
});

test('text changed and then restored has to be read again', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  approveAll(session);
  project.edit('a.ts', 'x(', 'y(');
  await session.refresh();
  project.edit('a.ts', 'y(', 'x(');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():needs_review']);
});

test('an identical change in another place is not approved', async (t) => {
  const project = new Project(t);
  const same = 'a\nb\nc\nd\ne\nf\ng\nh\n';
  project.write('a.txt', `${same}---\n${same}===\n${same}`);
  project.commit('start');
  project.write('a.txt', `${same.replace('d', 'D')}---\n${same}===\n${same}`);
  const session = await project.open();
  approveAll(session);
  project.write('a.txt', `${same}---\n${same.replace('d', 'D')}===\n${same}`);
  await session.refresh();
  assert.deepEqual(blocks(session).map((b) => session.status(b)), ['needs_review']);
});

test('a block that no longer exists cannot be approved', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const shown = blocks(session)[0]!.id;
  project.edit('a.ts', 'x(', 'y(');
  await session.refresh();
  assert.equal(session.approve(shown), false);
  assert.deepEqual(statuses(session), ['one():needs_review']);
});

test('approvals survive a commit and a different starting point', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  const start = project.git('rev-parse', 'HEAD').trim();
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  project.write('new.ts', fn('fresh') + fn('other'));
  const session = await project.open();
  session.approve(block(session, 'one()').id);
  session.approve(block(session, 'fresh()').id);

  project.commit('agent');
  await session.refresh();
  assert.equal(blocks(session).length, 0);
  assert.equal(session.hasEscaped, true, 'unread blocks were committed');

  await session.showEscaped();
  assert.deepEqual(session.scope, { kind: 'since', base: start });
  assert.equal(session.scopeLabel, 'Last commit');
  assert.deepEqual(statuses(session), [
    'one():ok', 'two():needs_review', 'fresh():ok', 'other():needs_review',
  ]);

  // The starting point is fixed: a new commit is added to the list.
  project.write('later.ts', fn('later'));
  project.commit('another');
  await session.refresh();
  assert.equal(session.scopeLabel, 'Last 2 commits');
  assert.equal(session.status(block(session, 'later()')), 'needs_review');
  assert.equal(session.status(block(session, 'one()')), 'ok');
});

test('committing only verified blocks raises no warning', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  approveAll(session);
  project.commit('reviewed');
  await session.refresh();
  assert.equal(session.hasEscaped, false);
});

test('unread commits made while the editor was closed are noticed', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  const first = await project.open();
  await first.flush();
  project.edit('a.ts', 'step3', 'x');
  project.commit('agent');
  assert.equal((await project.open()).hasEscaped, true);
});

test('new files: every function is its own block and keeps its approval', async (t) => {
  const project = new Project(t);
  project.write('start.txt', 'x\n');
  project.commit('start');
  project.write('new.ts', `import a from 'a';\n\n${fn('one')}${fn('two')}${fn('three')}`);
  const session = await project.open();
  assert.deepEqual(blocks(session).map((b) => b.label), [null, 'one()', 'two()', 'three()']);
  approveAll(session);
  project.edit('new.ts', 'step3("two")', 'x("two")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['new.ts:ok', 'one():ok', 'two():needs_review', 'three():ok']);
});

test('new files: a moved or duplicated function has to be read again', async (t) => {
  const project = new Project(t);
  project.write('start.txt', 'x\n');
  project.commit('start');
  project.write('new.ts', fn('one') + fn('two') + fn('three'));
  const session = await project.open();
  approveAll(session);
  project.write('new.ts', fn('two') + fn('three') + fn('one'));
  await session.refresh();
  assert.deepEqual(statuses(session), ['two():ok', 'three():ok', 'one():needs_review']);

  project.write('new.ts', fn('two') + fn('two') + fn('three'));
  await session.refresh();
  assert.deepEqual(statuses(session), ['two():needs_review', 'two():needs_review', 'three():ok']);
});

test('the review is restored after a restart, a damaged file is kept aside', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  approveAll(session);
  await session.flush();
  assert.deepEqual(statuses(await project.open()), ['one():ok']);
  assert.equal(project.git('status', '--short').trim(), 'M a.ts');

  writeFileSync(project.stateFile, '{ broken');
  const { state, damagedCopy } = await new Store(project.stateFile).load();
  assert.equal(state.approvals.size, 0);
  assert.ok(damagedCopy && readdirSync(path.dirname(project.stateFile)).includes(path.basename(damagedCopy)));
});

test('a starting point that no longer exists is reported, the old list stays', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  await session.setScope({ kind: 'since', base: 'f'.repeat(40) });
  assert.match(session.error!, /no longer exists/);
  assert.equal(blocks(session).length, 1);
});
