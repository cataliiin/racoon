import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { LineRange } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { recapState } from '../../src/session/view/recapState.ts';
import { commentSubject } from '../../src/session/view/words.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

const lineOf = (project: Project, text: string) => project.read('a.ts').split('\n').findIndex((line) => line.includes(text)) + 1;
const at = (start: number, count = 1): LineRange => ({ side: 'new', start, count });
const subjects = (session: ReviewSession) => session.drafts.map((thread) => commentSubject(session, thread));

async function send(session: ReviewSession, ignored?: 'resend' | 'drop') {
  let clipboard = '';
  const result = await session.send(async (message) => void (clipboard = message), ignored);
  return { result, clipboard };
}

/** Three functions, the first two changed; `three()` is far from any change. */
async function start(t: TestContext) {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two') + '\n\n\n\n' + fn('three'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'agent("one")');
  project.edit('a.ts', 'step3("two")', 'agent("two")');
  const session = await project.open();
  return { project, session };
}

test('several lines of a block can each have a draft, next to the one about the block', async (t) => {
  const { project, session } = await start(t);
  const { id } = block(session, 'one()');
  const line = lineOf(project, 'step1("one")');
  assert.equal(session.saveLineDraft(id, at(line), 'why?'), true);
  assert.equal(session.saveLineDraft(id, at(line + 3, 2), 'use a loop', 'mine'), true);
  assert.equal(session.saveComment(id, 'split it'), true);
  assert.deepEqual(subjects(session), [`Line ${line} · one()`, `Lines ${line + 3}-${line + 4} · one()`, 'Whole block · one()']);
  assert.equal(session.drafts[1]!.id, 'mine', 'the page can name a draft before it is saved');
  assert.equal(session.draftOf(block(session, 'one()'))?.comment, 'split it');
  assert.equal(session.draftOn(block(session, 'one()'), at(line))?.comment, 'why?');
  session.saveLineDraft(id, at(line + 3, 2), '', 'mine');
  assert.equal(session.drafts.length, 2, 'an emptied one goes away');
  assert.equal(session.saveLineDraft(id, at(500), 'nowhere'), false);

  // Code belongs to the block, whatever else was written about it.
  session.saveCode(id, 'x');
  assert.deepEqual(session.drafts.map(({ code }) => code), [undefined, 'x']);
});

test('the message quotes the lines, with a little of what is around them', async (t) => {
  const { project, session } = await start(t);
  const { id } = block(session, 'one()');
  const line = lineOf(project, 'agent("one")');
  session.saveComment(id, 'split it');
  session.saveLineDraft(id, at(line), 'use the new API');
  session.saveLineDraft(id, { side: 'old', start: line, count: 1 }, 'why did it go?');
  const message = session.preview();
  assert.match(message, /## 1\. `a\.ts` · one\(\) · whole block, lines? /, 'first what is about all of the block');
  assert.match(message, new RegExp(`· one\\(\\) · line ${line}\n\n\\*\\*Comment:\\*\\* use the new API\n\n\\*\\*The line I commented on:\\*\\*\n\`\`\`ts\n  agent\\("one"\\);\n\`\`\`\n\n\\*\\*The change around it:\\*\\*\n\`\`\`diff\n[^\`]*-  step3\\("one"\\);\n\\+  agent\\("one"\\);\n`));
  assert.match(message, new RegExp(`· one\\(\\) · deleted line ${line}\n[^#]*step3\\("one"\\);`));
  session.setForm({ code: false });
  assert.doesNotMatch(session.preview(), /agent\("one"\)/, 'only the places');
  const { items } = recapState(session);
  assert.deepEqual(items.map(({ subject, canPropose }) => [subject, canPropose]), [
    ['Whole block · one()', true], [`Line ${line} · one()`, false], [`Deleted line ${line} · one()`, false],
  ]);
});

test('each request follows its own lines', async (t) => {
  const { project, session } = await start(t);
  const { id } = block(session, 'one()');
  const line = lineOf(project, 'step1("one")');
  session.saveLineDraft(id, at(line), 'first');
  session.saveLineDraft(id, at(line + 5), 'second');
  await send(session);
  assert.deepEqual(statuses(session).slice(0, 1), ['one():sent']);

  project.write('a.ts', `// new\n// lines\n${project.read('a.ts').replace('step6("one")', 'better("one")')}`);
  await session.refresh();
  const [first, second] = session.threadsOf(blocks(session).find(({ label }) => label === 'one()')!);
  assert.deepEqual([first, second].map((thread) => session.isTouched(thread!)), [false, true]);
  assert.deepEqual([first, second].map((thread) => commentSubject(session, thread!)), [`Line ${line + 2} · one()`, `Line ${line + 7} · one()`]);
  assert.equal(session.status(block(session, 'one()')), 'needs_review', 'there is something new to read');
  assert.deepEqual(session.requests, { changed: 1, total: 2 });
  assert.deepEqual(session.unanswered.map(({ comment }) => comment), ['first']);

  // A new comment goes on only with what was asked about the same lines.
  session.saveLineDraft(block(session, 'one()').id, at(line + 7), 'still not it');
  session.saveLineDraft(block(session, 'one()').id, at(line + 4), 'another matter');
  const { clipboard } = await send(session, 'drop');
  assert.equal(clipboard.match(/I asked before:\*\* second/g)?.length, 1);
  assert.match(clipboard, /I asked before:\*\* second\n\n\*\*Comment:\*\* still not it/);
});

test('lines that cannot be found anymore leave the comment to the block', async (t) => {
  const { project, session } = await start(t);
  const line = lineOf(project, 'agent("one")');
  session.saveLineDraft(block(session, 'one()').id, at(line), 'keep the old name');
  project.edit('a.ts', '  agent("one");\n', '');
  await session.refresh();
  assert.deepEqual(subjects(session), [`Whole block · one() · was on line ${line}`]);
  assert.match(session.preview(), /The line I commented on, which changed since:\*\*\n```ts\n  agent\("one"\);/);
  session.acknowledge(session.drafts[0]!.id);
  assert.deepEqual(subjects(session), ['Whole block · one()']);
});

test('an unchanged line can be commented on, and is followed until it changes', async (t) => {
  const { project, session } = await start(t);
  const line = lineOf(project, 'step3("three")');
  assert.equal(await session.commentUnchanged('a.ts', line, ['  step3("three");'], 'here too'), true);
  assert.equal(await session.commentUnchanged('a.ts', line, ['not there'], 'x'), false);
  assert.equal(await session.commentUnchanged('a.ts', lineOf(project, 'agent("two")'), ['  agent("two");'], 'x'), false, 'this one has a block');
  const progress = session.progress();
  assert.deepEqual(subjects(session), [`Line ${line} · three()`]);
  assert.deepEqual(session.looseThreads().map((thread) => session.whereabouts(thread)?.shown), ['not changed']);
  assert.deepEqual(progress, { done: 0, total: 2 }, 'nothing more to read');
  assert.match(session.preview(), new RegExp(`· three\\(\\) · line ${line}\n[^]*still in the file, at line ${line}\\. Below is what I commented on\\.\n\n\\*\\*The line I commented on:\\*\\*\n\`\`\`ts\n  step3\\("three"\\);`));

  project.write('a.ts', `// new\n${project.read('a.ts')}`);
  await session.refresh();
  assert.deepEqual(subjects(session), [`Line ${line + 1} · three()`]);
  await send(session);
  assert.equal(session.unsettled.length, 1);
  await session.flush();

  const again = await project.open();
  project.edit('a.ts', 'step3("three")', 'agent("three")');
  await again.refresh();
  const three = block(again, 'three()');
  assert.deepEqual(again.threadsOf(three).map((thread) => [commentSubject(again, thread), again.isTouched(thread)]), [[`Line ${line + 1} · three()`, true]]);
  assert.equal(again.isAnswered(three), true);
});

test('a change next to an unchanged line is not an answer', async (t) => {
  const { project, session } = await start(t);
  const line = lineOf(project, 'step3("three")');
  await session.commentUnchanged('a.ts', line, ['  step3("three");'], 'here too');
  await send(session);
  project.edit('a.ts', 'step7("three")', 'agent("three")');
  await session.refresh();
  const three = block(session, 'three()');
  assert.equal(session.threadsOf(three).length, 1);
  assert.equal(session.isAnswered(three), false);
  assert.deepEqual(session.requests, { changed: 0, total: 1 });
});

test('after a commit, a comment on lines is still found among others that look the same', async (t) => {
  const project = new Project(t);
  const twin = (name: string) => `function ${name}() {\n  check();\n  use("${name}");\n}\n\n\n\n\n\n`;
  project.write('a.ts', ['a', 'b', 'c', 'd'].map(twin).join('') + fn('end'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const line = lineOf(project, 'use("c")') - 1;
  await session.commentUnchanged('a.ts', line, ['  check();'], 'not here');
  project.write('a.ts', `// one\n// two\n// three\n// four\n// five\n// six\n// seven\n// eight\n${project.read('a.ts')}`);
  project.commit('agent');
  await session.refresh();
  assert.deepEqual(subjects(session), [`Line ${line + 8} · c()`]);
});

test('the last message can be taken back, with the lines each comment was on', async (t) => {
  const { project, session } = await start(t);
  const line = lineOf(project, 'agent("one")');
  session.saveLineDraft(block(session, 'one()').id, at(line), 'x');
  project.edit('a.ts', '  agent("one");\n', '');
  await session.refresh();
  await send(session);
  session.takeBack();
  assert.deepEqual(subjects(session), [`Whole block · one() · was on line ${line}`]);
  // Asked again on the same lines, two comments become one.
  assert.equal(session.drafts.length, 1);
});

test('the panel knows which lines can be commented on, and where each comment is', async (t) => {
  const { project, session } = await start(t);
  const line = lineOf(project, 'agent("one")');
  const one = block(session, 'one()');
  session.saveLineDraft(one.id, at(line), 'x');
  await session.commentUnchanged('a.ts', lineOf(project, 'step3("three")'), ['  step3("three");'], 'y');
  const view = async () => (await panelState(session, new Highlighter(), 'a.ts', 20)).file!;
  const { blocks: [shown], loose } = await view();
  assert.deepEqual(shown!.commentable, { first: one.newStart, last: one.newStart + one.newCount - 1 }, 'not what is only shown around it');
  assert.deepEqual(shown!.threads.map(({ lines, onLines, changed }) => [lines, onLines, changed]), [[at(line), true, false]]);
  assert.deepEqual(loose.map(({ subject, where }) => [subject, where?.text]), [[`Line ${lineOf(project, 'step3("three")')} · three()`, 'not changed']]);

  await send(session);
  project.edit('a.ts', 'step7("one")', 'agent7("one")');
  await session.refresh();
  assert.deepEqual((await view()).blocks[0]!.threads.map(({ changed, blockChanged }) => [changed, blockChanged]), [[false, true]]);
  project.edit('a.ts', 'agent("one")', 'better("one")');
  await session.refresh();
  assert.deepEqual((await view()).blocks[0]!.threads.map(({ changed, continued }) => [changed, continued]), [[true, false]]);
  session.saveLineDraft(block(session, 'one()').id, at(line), 'almost');
  assert.deepEqual((await view()).blocks[0]!.threads.map(({ state, continued }) => [state, continued]), [['sent', true], ['draft', true]]);
});

test('among lines that are the same, a comment stays on its own', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', '  step3("one");\n', '  retry();\n  save();\n  retry();\n  save();\n  retry();\n');
  const session = await project.open();
  const second = lineOf(project, 'save();') + 1;
  session.saveLineDraft(block(session, 'one()').id, at(second), 'only this one');
  project.edit('a.ts', 'step0("one")', 'step0("one", 1);\n  extra()');
  await session.refresh();
  assert.deepEqual(subjects(session), [`Line ${second + 1} · one()`]);
});

test('CRLF files work the same', async (t) => {
  const project = new Project(t);
  const crlf = (text: string) => text.replaceAll('\n', '\r\n');
  project.write('a.ts', crlf(`${fn('one')}\n\n\n\n${fn('two')}`));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'agent("one")');
  const session = await project.open();
  const [line, other] = [lineOf(project, 'agent("one")'), lineOf(project, 'step3("two")')];
  session.saveLineDraft(block(session, 'one()').id, at(line), 'x');
  assert.equal(await session.commentUnchanged('a.ts', other, ['  step3("two");'], 'y'), true);
  project.write('a.ts', crlf('// new\n') + project.read('a.ts').replace('step5("one")', 'agent5("one")'));
  await session.refresh();
  assert.deepEqual(subjects(session), [`Line ${line + 1} · one()`, `Line ${other + 1} · two()`]);
});

test('lines around a deleted function can be commented on, and only later changes are news', async (t) => {
  const project = new Project(t);
  const rest = `const above = 'the first of them';\n\nconst below = 'the second of them';\n`;
  project.write('a.ts', `${fn('one')}\n${rest.replace('\n\n', `\n\n${fn('gone')}`)}`);
  project.commit('start');
  project.write('a.ts', `${fn('one')}\n${rest}`);
  const session = await project.open();
  assert.deepEqual(blocks(session).map(({ label, newCount }) => [label, newCount]), [['gone()', 0]]);
  const above = lineOf(project, 'const above');
  for (const count of [1, 2, 3]) {
    assert.equal(await session.commentUnchanged('a.ts', above, project.read('a.ts').split('\n').slice(above - 1, above - 1 + count), `on ${count}`), true);
  }
  const shown = () => session.looseThreads().map((thread) => [thread.comment, session.linesOf(thread)!.start, session.whereabouts(thread)?.shown]);
  await session.refresh();
  assert.deepEqual(shown(), [1, 2, 3].map((count) => [`on ${count}`, above, 'not changed']), 'also with the deletion between them');

  project.write('a.ts', `// new\n${project.read('a.ts')}`);
  await session.refresh();
  assert.deepEqual(shown(), [1, 2, 3].map((count) => [`on ${count}`, above + 1, 'not changed']));

  await send(session);
  project.edit('a.ts', 'the second of them', 'another one');
  await session.refresh();
  const answered = session.threadsOf(blocks(session).find((item) => item.lines.some(({ text }) => text.includes('another one')))!);
  assert.deepEqual(answered.map((thread) => [thread.comment, session.isTouched(thread)]).sort(), [['on 1', false], ['on 2', true], ['on 3', true]], 'or right next to them');
});
