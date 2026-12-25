import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { recapState } from '../../src/session/view/recapState.ts';
import { finishedText } from '../../src/session/view/words.ts';
import { fn, Project } from './project.ts';

const shown = (session: ReviewSession) => session.looseThreads().map((thread) => session.whereabouts(thread)!.shown);

/** A change in the middle of a file, with a comment on it. */
async function commented(t: TestContext, sent: boolean): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write('a.ts', fn('one') + '\n\n\n' + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("two")', 'agentWork("two")');
  const session = await project.open();
  session.saveComment(session.snapshot.files[0]!.blocks[0]!.id, 'use a map');
  assert.equal(session.whereabouts(session.drafts[0]!), null, 'there is a block');
  if (sent) assert.equal((await session.send(async () => {})).kind, 'sent');
  return { project, session };
}

const lineOf = (project: Project, text: string) => project.read('a.ts').split('\n').findIndex((line) => line.includes(text)) + 1;

test('code that was committed is still found, even on other lines', async (t) => {
  const { project, session } = await commented(t, false);
  project.commit('agent');
  await session.refresh();
  assert.deepEqual(shown(session), [`still in the file, line ${lineOf(project, 'agentWork')}`]);

  project.write('a.ts', `// a\n// b\n${project.read('a.ts')}`);
  project.commit('more');
  await session.refresh();
  const line = lineOf(project, 'agentWork');
  assert.deepEqual(shown(session), [`still in the file, line ${line}`]);
  assert.match(session.preview(), new RegExp(`two\\(\\) · lines ${line - 3}-${line + 3}[^]*still in the file, at line ${line}\\. Below`));

  // Only the lines around it are others now.
  project.edit('a.ts', 'step2("two")', 'other("two")');
  project.commit('around');
  await session.refresh();
  assert.deepEqual(shown(session), [`still in the file, line ${line}`]);
});

test('code that was rewritten, taken out or deleted is told apart', async (t) => {
  const { project, session } = await commented(t, true);
  project.edit('a.ts', 'agentWork("two")', 'mapped("two", 1)');
  await session.refresh();
  assert.deepEqual(shown(session), [], 'in the review it stays on its block');
  project.commit('agent');
  await session.refresh();
  assert.deepEqual(shown(session), [`changed since, now at line ${lineOf(project, 'mapped')}`]);

  project.edit('a.ts', 'mapped("two", 1)', 'step3("two")');
  project.commit('back');
  await session.refresh();
  assert.deepEqual(shown(session), ['no longer in the file']);
  assert.equal(session.whereabouts(session.looseThreads()[0]!)!.present, false);

  project.git('rm', '-q', 'a.ts');
  project.commit('gone');
  await session.refresh();
  assert.deepEqual(shown(session), ['its file no longer exists']);
});

test('a comment on deleted code tells whether it is still deleted', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + '\n\n\n' + fn('two'));
  project.commit('start');
  project.edit('a.ts', '  step3("two");\n', '');
  const session = await project.open();
  session.saveComment(session.snapshot.files[0]!.blocks[0]!.id, 'why?');
  project.commit('agent');
  await session.refresh();
  assert.match(shown(session)[0]!, /^still deleted, line \d+$/);
  project.edit('a.ts', '  step2("two");\n', '  step2("two");\n  step3("two");\n');
  project.commit('back');
  await session.refresh();
  assert.deepEqual(shown(session), ['changed since']);
});

test('comments without a block keep the order of the file, also after Undo', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + '\n\n\n' + fn('two'));
  project.commit('start');
  project.write('a.ts', project.read('a.ts').replaceAll('step3', 'agentWork'));
  const session = await project.open();
  session.snapshot.files[0]!.blocks.forEach((block, index) => session.saveComment(block.id, String(index)));
  project.commit('agent');
  await session.refresh();
  const first = session.discard(session.looseThreads()[0]!.id)!;
  assert.equal(session.restoreDraft(first), true);
  assert.deepEqual(session.looseThreads().map(({ comment }) => comment), ['0', '1']);
});

test('an open request stays until the user closes it, and can come back', async (t) => {
  const { project, session } = await commented(t, true);
  project.commit('agent');
  project.write('b.ts', fn('b'));
  await session.refresh();
  assert.deepEqual(recapState(session).unanswered.map(({ comment, news }) => [comment, news.split(',')[0]]), [['use a map', 'still in the file']]);

  for (const block of session.snapshot.files[0]!.blocks) session.approve(block.id);
  assert.equal(finishedText(session), '✓ All code is Ok · 1 comment left');
  session.setForm({ note: 'something else' });
  assert.equal((await session.send(async () => {})).kind, 'sent');
  assert.equal(session.unsettled.length, 1, 'another message does not close it');

  const [thread] = session.unsettled;
  session.discard(thread!.id);
  assert.equal(finishedText(session), '✓ Everything is Ok.');
  assert.equal(session.restoreDraft(thread!), true);
  assert.equal(session.unsettled.length, 1);

  const { file } = await panelState(session, new Highlighter(), 'a.ts');
  assert.deepEqual(file?.loose.map(({ where }) => where?.canOpen), [true]);
  session.resend(thread!.id);
  session.editDraft(thread!.id, 'use a map, please');
  assert.match(session.preview(), /use a map, please/);
  await session.setScope({ kind: 'since', base: project.git('rev-parse', 'HEAD~1').trim() });
  assert.equal(session.looseThreads().length, 0, 'its block is back');
});
