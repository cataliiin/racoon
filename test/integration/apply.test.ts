import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentCode } from '../../src/core/types.ts';
import type { Adopted, ReviewSession } from '../../src/session/session.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

function propose(session: ReviewSession, id: string, change: (code: string) => string): string {
  const code = change(currentCode(session.findBlock(id)!).join('\n'));
  session.saveDraft(id, { comment: '', code });
  return session.drafts.at(-1)!.id;
}

test('writes only the block and marks it verified', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const before = project.read('a.ts');
  const session = await project.open();
  const draft = propose(session, block(session, 'one()').id, (code) => code.replace('x(', 'mine('));
  assert.equal(project.read('a.ts'), before, 'a proposal leaves the file alone');
  assert.equal(await session.apply(draft), 'applied');
  assert.equal(project.read('a.ts'), before.replace('x("one")', 'mine("one")'));
  assert.deepEqual(statuses(session), ['one():ok', 'two():needs_review']);
  assert.equal(session.drafts.length, 0);
});

test('keeps CRLF, a missing final newline and the BOM', async (t) => {
  const project = new Project(t);
  project.write('a.txt', '\ufeffa\r\nb\r\nc');
  project.commit('start');
  project.write('a.txt', '\ufeffa\r\nB\r\nc');
  const session = await project.open();
  const draft = propose(session, blocks(session)[0]!.id, (code) =>
    code.replaceAll('\r', '').replace('B', 'B1\nB2').replace('\ufeff', ''),
  );
  assert.equal(await session.apply(draft), 'applied');
  assert.equal(project.read('a.txt'), '\ufeffa\r\nB1\r\nB2\r\nc');
  assert.deepEqual(blocks(session).map((b) => session.status(b)), ['ok']);
});

test('works when Git converts line endings', async (t) => {
  const project = new Project(t);
  project.git('config', 'core.autocrlf', 'true');
  project.write('a.txt', 'a\r\nb\r\nc\r\n');
  project.commit('start');
  project.write('a.txt', 'a\r\nB\r\nc\r\n');
  const session = await project.open();
  const draft = propose(session, blocks(session)[0]!.id, (code) => code.replace('B', 'BB'));
  assert.equal(await session.apply(draft), 'applied');
  assert.equal(project.read('a.txt'), 'a\r\nBB\r\nc\r\n');
});

test('refuses to overwrite a block that changed in the meantime', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const draft = propose(session, blocks(session)[0]!.id, (code) => code.replace('x(', 'mine('));
  project.edit('a.ts', 'x(', 'agent(');
  const content = project.read('a.ts');
  assert.equal(await session.apply(draft), 'changed');
  assert.equal(project.read('a.ts'), content);
  assert.equal(session.drafts.length, 1, 'the proposal is kept');
});

test('refuses files that are not UTF-8', async (t) => {
  const project = new Project(t);
  project.write('a.txt', Buffer.from('caf\xe9\nx\n', 'latin1'));
  const session = await project.open();
  const draft = propose(session, blocks(session)[0]!.id, (code) => code.replace('x', 'y'));
  assert.equal(await session.apply(draft), 'unsupported');
});

test('code merged with an unread neighbour stays to be read', async (t) => {
  const project = new Project(t);
  const lines = Array.from({ length: 24 }, (_, i) => `line ${i}`);
  project.write('a.txt', `${lines.join('\n')}\n`);
  project.commit('start');
  const agent = lines.map((l, i) => (i === 5 || i === 13 ? `${l} agent` : l));
  project.write('a.txt', `${agent.join('\n')}\n`);
  const session = await project.open();
  assert.equal(blocks(session).length, 2);
  // Changing the last context line brings the two changes within one block.
  const draft = propose(session, blocks(session)[0]!.id, (code) => code.replace('line 8', 'line 8 mine'));
  assert.equal(await session.apply(draft), 'review');
  assert.deepEqual(blocks(session).map((b) => session.status(b)), ['needs_review']);
});

test('applies inside a new file, and can delete a block there', async (t) => {
  const project = new Project(t);
  project.write('new.ts', fn('one') + fn('two') + fn('three'));
  const session = await project.open();
  const draft = propose(session, block(session, 'two()').id, (code) => code.replace('original', 'mine'));
  assert.equal(await session.apply(draft), 'applied');
  assert.deepEqual(statuses(session), ['one():needs_review', 'two():ok', 'three():needs_review']);
  const removal = propose(session, block(session, 'three()').id, () => '');
  assert.equal(await session.apply(removal), 'applied');
  assert.equal(project.read('new.ts'), fn('one') + fn('two').replace('original', 'mine'));
});

test('reverting a change by hand leaves nothing to review', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const draft = propose(session, blocks(session)[0]!.id, (code) => code.replace('x(', 'step3('));
  assert.equal(await session.apply(draft), 'applied');
  assert.equal(blocks(session).length, 0);
});

test('the comment stays after writing, about the new block', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  const session = await project.open();
  const [target] = blocks(session);
  const code = currentCode(target!).join('\n').replace('x(', 'mine(');
  session.saveDraft(target!.id, { comment: 'update the callers', code });
  assert.equal(await session.apply(session.drafts[0]!.id), 'applied');

  assert.equal(session.drafts[0]?.code, undefined);
  assert.equal(session.blockOf(session.drafts[0]!)?.id, blocks(session)[0]!.id);
  assert.equal(session.changedSince(session.drafts[0]!), false);
  assert.deepEqual(statuses(session), ['one():draft']);
  let message = '';
  await session.send(async (text) => void (message = text));
  assert.match(message, /I changed this code myself; it is already in the file/);
  assert.match(message, /Comment:\*\* update the callers[\s\S]*Current code:\*\*\n```ts\n[\s\S]*mine\("one"\)/);
  assert.doesNotMatch(message, /Already verified/, 'the block is not listed twice');
  assert.deepEqual(statuses(session), ['one():ok'], 'the user has read their own code');

  // Nothing had to change here, so there is nothing to ask about.
  session.saveFileDraft('a.ts', 'next');
  assert.equal((await session.send(async () => {})).kind, 'sent');
});

test('a comment written later on own code keeps it verified; the agent changing it does not', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  await session.apply(propose(session, blocks(session)[0]!.id, (code) => code.replace('x(', 'mine(')));
  session.saveComment(blocks(session)[0]!.id, 'add a test');
  await session.flush();
  const again = await project.open();
  assert.match(again.preview(), /I changed this code myself/);
  await again.send(async () => {});
  assert.deepEqual(statuses(again), ['one():ok']);

  project.edit('a.ts', 'mine(', 'agent(');
  await again.refresh();
  assert.deepEqual(statuses(again), ['one():needs_review']);
  again.saveComment(blocks(again)[0]!.id, 'why?');
  assert.doesNotMatch(again.preview(), /I changed this code myself/);
});

test('changes elsewhere in the file go with the proposal', async (t) => {
  const project = new Project(t);
  project.write('a.ts', `import a from 'a';\n\n${fn('one')}${fn('two')}// end\n`);
  project.commit('start');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const target = block(session, 'two()');
  const outside = [
    { line: 1, removed: ["import a from 'a';"], added: ["import a from 'a';", "import b from 'b';"] },
    { line: 27, removed: [], added: ['// later'] },
  ];
  const before = project.read('a.ts');
  const code = currentCode(target).join('\n').replace('x(', 'b(');
  session.saveDraft(target.id, { comment: '', code, outside });
  assert.match(session.preview(), /@@ line 1 @@\n-import a from 'a';\n\+import a from 'a';\n\+import b from 'b';/);
  // Typing a comment must not drop them.
  session.saveComment(target.id, 'c');
  assert.equal(session.drafts[0]?.outside?.length, 2);

  assert.equal(await session.apply(session.drafts[0]!.id), 'applied');
  const lines = before.replace('x("two")', 'b("two")').split('\n');
  lines.splice(26, 0, '// later');
  lines.splice(1, 0, "import b from 'b';");
  assert.equal(project.read('a.ts'), lines.join('\n'));
  assert.equal(session.blockOf(session.drafts[0]!)?.label, 'two()');
});

test('a version already saved in the file is still a proposal over the old code', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3', 'x');
  const session = await project.open();
  const [base] = blocks(session);
  const code = currentCode(base!).join('\n').replace('x(', 'mine(');
  // Auto save wrote it down before the user decided.
  project.edit('a.ts', 'x(', 'mine(');
  await session.refresh();
  assert.equal(session.saveDraft(base!.id, { comment: '', code, outside: [], base }), true);
  project.edit('a.ts', 'mine(', 'x(');
  await session.refresh();
  const [draft] = session.drafts;
  assert.equal(draft?.code, code);
  assert.equal(session.blockOf(draft!)?.id, base!.id);
  assert.equal(session.changedSince(draft!), false);
  assert.equal(await session.apply(draft!.id), 'applied');
  assert.match(project.read('a.ts'), /mine\(/);
});

test('changes elsewhere are refused once the file is another one', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const target = block(session, 'two()');
  const code = currentCode(target).join('\n').replace('x(', 'y(');
  session.saveDraft(target.id, { comment: '', code, outside: [{ line: 1, removed: [], added: ['// top'] }] });
  project.write('a.ts', project.read('a.ts').replace('step1("one")', 'agent()'));
  const content = project.read('a.ts');
  assert.equal(await session.apply(session.drafts[0]!.id), 'changed');
  assert.equal(project.read('a.ts'), content);
});

test('when Git fails right after writing, the block stays to be read and the comment is kept', async (t) => {
  const project = new Project(t);
  project.write('a.txt', 'one\ntwo\nthree\n');
  project.commit('start');
  project.write('a.txt', 'one\nagent\nthree\n');
  const session = await project.open();
  session.saveDraft(blocks(session)[0]!.id, { comment: 'Keep this', code: 'one\nmine\nthree' });
  const real = session.refresh.bind(session);
  let calls = 0;
  session.refresh = async () => {
    if (++calls === 2) session.error = 'Git failed';
    else await real();
  };
  let adopted: Adopted | undefined;
  assert.equal(await session.apply(session.drafts[0]!.id, (result) => (adopted = result)), 'review');
  assert.equal(adopted!.unread, true);
  assert.equal(adopted!.block, null);
  assert.equal(project.read('a.txt'), 'one\nmine\nthree\n');

  await session.refresh();
  assert.equal(session.error, null);
  assert.equal(session.status(blocks(session)[0]!), 'draft');
  assert.deepEqual(session.drafts.map(({ comment, code }) => [comment, code]), [['Keep this', undefined]]);

  // It can still be taken back.
  assert.equal(await session.undoEdit(adopted!.own), 'restored');
  assert.equal(project.read('a.txt'), 'one\nagent\nthree\n');
});
