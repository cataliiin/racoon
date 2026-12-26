import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReviewSession } from '../../src/session/session.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

const say = (comment: string) => ({ comment });

async function send(session: ReviewSession, ignored?: 'resend' | 'drop') {
  let clipboard = '';
  const result = await session.send(async (message) => void (clipboard = message), ignored);
  return { result, clipboard };
}

/** Three changed functions, `two` with a comment already sent. */
async function afterSending(t: TestContext) {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + fn('three'));
  project.write('b.ts', fn('other'));
  project.commit('start');
  for (const name of ['one', 'two', 'three']) project.edit('a.ts', `step3("${name}")`, `x("${name}")`);
  const session = await project.open();
  session.approve(block(session, 'one()').id);
  session.saveDraft(block(session, 'two()').id, say('separă validarea'));
  const { clipboard } = await send(session);
  return { project, session, clipboard };
}

test('one full round: comment, send, agent edits, review again', async (t) => {
  const { project, session, clipboard } = await afterSending(t);
  assert.match(clipboard, /^These are my review comments[^\n]*\n\n## 1\. `a\.ts` · two\(\) · whole block, line \d+\n\n\*\*Comment:\*\* separă validarea\n\n\*\*Change under review:\*\*\n```diff\n/);
  assert.match(clipboard, /\n-  step3\("two"\);\n\+  x\("two"\);\n/, 'the agent sees what was there before');
  assert.match(clipboard, /## Already verified\n\nLeave these as they are\.[^\n]*\n\n- `a\.ts`: one\(\)/);
  assert.match(clipboard, /For each number, say briefly what you changed, or why you did not\.\n$/);
  assert.deepEqual(statuses(session), ['one():ok', 'two():sent', 'three():needs_review']);

  project.edit('a.ts', 'x("two")', 'validate("two")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():ok', 'two():needs_review', 'three():needs_review']);
  const [thread] = session.threadsOf(block(session, 'two()'));
  assert.equal(thread?.state, 'sent');
  assert.ok(thread?.origin.code.some((line) => line.includes('x("two")')), 'the old code is kept');

  session.approve(block(session, 'two()').id);
  assert.equal(session.threadsOf(block(session, 'two()')).length, 0);
});

test('nothing is marked as sent when the clipboard fails', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  const session = await project.open();
  session.saveDraft(blocks(session)[0]!.id, say('hm'));
  await assert.rejects(session.send(() => Promise.reject(new Error('clipboard'))));
  assert.deepEqual(statuses(session), ['one():draft']);
});

test('a draft survives a code change and warns about it', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  session.saveDraft(blocks(session)[0]!.id, say('hm'));
  project.edit('a.ts', 'x(', 'y(');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():draft']);
  const [draft] = session.drafts;
  assert.equal(session.changedSince(draft!), true);
  session.acknowledge(draft!.id);
  assert.equal(session.changedSince(draft!), false);
});

test('an emptied draft disappears; a comment withdraws the approval', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  const session = await project.open();
  const { id, lines } = blocks(session)[0]!;
  session.approve(id);
  session.saveDraft(id, say('totuși'));
  assert.deepEqual(statuses(session), ['one():draft']);
  session.saveDraft(id, { ...say('  '), code: lines.map((line) => line.text).join('\n') });
  assert.deepEqual(statuses(session), ['one():needs_review']);
});

test('ignored comments are asked about, then sent again or dropped', async (t) => {
  for (const choice of ['resend', 'drop'] as const) {
    const { session } = await afterSending(t);
    session.saveDraft(block(session, 'three()').id, say('altceva'));
    const asked = await send(session);
    assert.equal(asked.result.kind, 'ignored');
    assert.equal(asked.clipboard, '');
    const { clipboard } = await send(session, choice);
    assert.equal(clipboard.includes('separă validarea'), choice === 'resend');
    assert.equal(
      session.status(block(session, 'two()')),
      choice === 'resend' ? 'sent' : 'needs_review',
    );
  }
});

test('history lasts one round', async (t) => {
  const { project, session } = await afterSending(t);
  project.edit('a.ts', 'x("two")', 'validate("two")');
  await session.refresh();
  session.saveDraft(block(session, 'three()').id, say('altceva'));
  const { clipboard } = await send(session);
  assert.ok(!clipboard.includes('separă validarea'));
  assert.equal(session.threadsOf(block(session, 'two()')).length, 0);
});

test('dismiss hides the comment only; resend attaches the current code', async (t) => {
  const { project, session } = await afterSending(t);
  project.edit('a.ts', 'x("two")', 'validate("two")');
  await session.refresh();
  const [thread] = session.threadsOf(block(session, 'two()'));
  session.resend(thread!.id);
  assert.match(session.preview(), /separă validarea[\s\S]*validate\("two"\)/);
  await send(session);
  session.discard(thread!.id);
  assert.deepEqual(statuses(session), ['one():ok', 'two():needs_review', 'three():needs_review']);
});

test('tracking: lines added above', async (t) => {
  const { project, session } = await afterSending(t);
  project.write('a.ts', `// one\n// two\n${project.read('a.ts')}`);
  await session.refresh();
  assert.equal(session.status(block(session, 'two()')), 'sent');
});

test('tracking: moved nearly identical to another file', async (t) => {
  const { project, session } = await afterSending(t);
  const moved = fn('two').replace('step3("two")', 'x("two")');
  project.write('a.ts', project.read('a.ts').replace(moved, ''));
  project.write('moved.ts', moved);
  await session.refresh();
  const target = blocks(session).find((item) => item.path === 'moved.ts')!;
  assert.deepEqual(session.threadsOf(target).map((thread) => thread.comment), ['separă validarea']);
});

test('a deleted draft can be brought back, unless another one took its place', async (t) => {
  const { session } = await afterSending(t);
  const id = () => block(session, 'three()').id;
  session.saveDraft(id(), { comment: 'why?', code: 'better();' });
  const deleted = session.discard(session.drafts[0]!.id)!;
  assert.equal(session.drafts.length, 0);
  assert.equal(session.restoreDraft(deleted), true);
  const [back] = session.threadsOf(block(session, 'three()'));
  assert.deepEqual([back?.comment, back?.code], ['why?', 'better();']);

  session.discard(back!.id);
  session.saveDraft(id(), say('another'));
  assert.equal(session.restoreDraft(deleted), false);
  assert.deepEqual(session.drafts.map((draft) => draft.comment), ['another']);
});

test('tracking: a comment does not move to another block with the same change', async (t) => {
  // Too long to be read whole, so the two blocks are only the lines around the change.
  const body = Array.from({ length: 70 }, (_, i) => `  const v${i} = ${i};\n`).join('');
  const old = `function a() {\n${body}}\n\nfunction b() {\n${body}}\n`;
  const project = new Project(t);
  project.write('twins.ts', old);
  project.commit('start');
  project.write('twins.ts', old.replaceAll('v9 = 9', 'v9 = 99'));
  const session = await project.open();
  const [first, second] = blocks(session);
  assert.equal(first!.fingerprint, second!.fingerprint);
  session.saveDraft(first!.id, say('here'));

  project.write('twins.ts', project.read('twins.ts').replace('v9 = 99', 'v9 = 98'));
  await session.refresh();
  assert.deepEqual(blocks(session).map((item) => session.threadsOf(item).length), [1, 0]);

  project.write('twins.ts', project.read('twins.ts').replace('v9 = 98', 'v9 = 9'));
  await session.refresh();
  assert.deepEqual(blocks(session).map((item) => session.threadsOf(item).length), [0]);
  assert.equal(session.looseThreads('twins.ts').length, 1);
});

test('tracking: a reverted block leaves the comment at file level', async (t) => {
  const { project, session } = await afterSending(t);
  project.edit('a.ts', 'x("two")', 'step3("two")');
  await session.refresh();
  assert.deepEqual(session.looseThreads('a.ts').map((thread) => thread.comment), ['separă validarea']);
  project.git('checkout', '--', 'a.ts');
  await session.refresh();
  assert.equal(session.looseThreads('a.ts').length, 1, 'even when the file leaves the list');
});

test('tracking: comments follow their block through a commit', async (t) => {
  const { project, session } = await afterSending(t);
  session.saveDraft(block(session, 'three()').id, say('ciornă'));
  project.commit('agent');
  await session.refresh();
  assert.equal(session.looseThreads().length, 2);
  await session.setScope({ kind: 'since', base: project.git('rev-parse', 'HEAD~1').trim() });
  assert.equal(session.looseThreads().length, 0);
  assert.deepEqual(statuses(session), ['one():ok', 'two():sent', 'three():draft']);
});

test('tracking: a block split without a clear successor goes to file level', async (t) => {
  const project = new Project(t);
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  project.write('a.txt', lines.join('\n'));
  project.commit('start');
  // One long change, later reduced to two small ones at its ends.
  project.write('a.txt', lines.map((l, i) => (i >= 5 && i <= 24 ? `${l} agent` : l)).join('\n'));
  const session = await project.open();
  session.saveDraft(blocks(session)[0]!.id, say('prea mult'));
  project.write('a.txt', lines.map((l, i) => (i === 5 || i === 24 ? `${l} new` : l)).join('\n'));
  await session.refresh();
  assert.equal(blocks(session).length, 2);
  assert.deepEqual(session.looseThreads('a.txt').map((thread) => thread.comment), ['prea mult']);
  assert.match(session.preview(), /This code is no longer in the file the way I saw it\. Below/);
});

test('text written while the block changes is never lost', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const shown = blocks(session)[0]!.id;
  project.edit('a.ts', 'x(', 'y(');
  await session.refresh();
  assert.equal(session.saveDraft(shown, say('scris pe versiunea veche')), true);
  assert.deepEqual(statuses(session), ['one():draft']);
  assert.equal(session.changedSince(session.drafts[0]!), true);

  const second = blocks(session)[0]!.id;
  session.discard(session.drafts[0]!.id);
  project.git('checkout', '--', 'a.ts');
  await session.refresh();
  assert.equal(session.saveDraft(second, say('blocul a dispărut')), true);
  const [draft] = session.looseThreads('a.ts');
  session.saveDraft(second, say('blocul a dispărut de tot'), draft!.id);
  assert.deepEqual(session.drafts.map((d) => d.comment), ['blocul a dispărut de tot']);
});
