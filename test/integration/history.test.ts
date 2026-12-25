import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { findRepository, hasGitFolder, recentCommits, safeDirectoryCommand, unpushedBase } from '../../src/git/history.ts';
import { readSnapshot } from '../../src/git/snapshot.ts';
import { fileNextTo } from '../../src/session/view/files.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { fn, Project } from './project.ts';

test('commits come with their author and size, newest first', async (t) => {
  const project = new Project(t);
  project.write('a.txt', 'one\ntwo\n');
  project.commit('start');
  project.write('a.txt', 'one\nTWO\nthree\n');
  project.write('b.txt', 'b\n');
  project.commit('second | with $(odd) “text”');
  project.git('commit', '-q', '--allow-empty', '-m', 'nothing');
  const { root } = (await project.open()).repository;
  const commits = await recentCommits(root, 10);
  assert.deepEqual(commits.map(({ subject, files, added, removed }) => [subject, files, added, removed]), [
    ['nothing', 0, 0, 0], ['second | with $(odd) “text”', 2, 3, 1], ['start', 1, 2, 0],
  ]);
  assert.equal(commits[0]!.parent, commits[1]!.hash);
  assert.equal(commits[2]!.parent, null);
  assert.ok(commits[0]!.author.length > 0);
  assert.equal((await recentCommits(root, 1)).length, 1);
});

test('a folder of another user comes with the command that allows it', async (t) => {
  const project = new Project(t);
  // Git's own way of testing this.
  process.env['GIT_TEST_ASSUME_DIFFERENT_OWNER'] = '1';
  t.after(() => delete process.env['GIT_TEST_ASSUME_DIFFERENT_OWNER']);
  const error: unknown = await findRepository(project.root).catch((reason: unknown) => reason);
  const command = safeDirectoryCommand(error)!;
  assert.match(command, /^git config --global --add safe\.directory \S/);
  assert.ok(command.includes(path.basename(project.root)), command);
  assert.equal(safeDirectoryCommand(new Error('dubious ownership')), null);
});

test('unpushed commits start where the upstream branch is', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  const { root } = (await project.open()).repository;
  assert.equal(await unpushedBase(root), null, 'there is no upstream');
  const start = project.git('rev-parse', 'HEAD').trim();
  const branch = project.git('branch', '--show-current').trim();
  project.git('branch', 'published');
  project.git('branch', '--set-upstream-to=published', branch);
  project.edit('a.ts', 'step3', 'x');
  project.commit('local');
  assert.equal(await unpushedBase(root), start);
});

test('a file counts as Ok only when all its blocks are', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step3("two")', 'x("two")');
  const session = await project.open();
  const [first, second] = session.findFile('a.ts')!.blocks;
  session.approve(first!.id);
  assert.equal(session.isFileOk('a.ts'), false);
  session.approve(second!.id);
  assert.equal(session.isFileOk('a.ts'), true);
  assert.equal(session.isFileOk('missing.ts'), false);
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).file?.canComment, false, 'what is Ok takes no comment');
  session.withdrawApproval(first!.id);
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).file?.canComment, true);
});

test('previous and next skip files where everything is Ok, unless asked not to', async (t) => {
  const project = new Project(t);
  for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) project.write(name, fn('one') + fn('two'));
  project.commit('start');
  for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
    project.edit(name, 'step3("one")', 'x("one")');
    project.edit(name, 'step3("two")', 'x("two")');
  }
  const session = await project.open();
  const ids = (name: string) => session.findFile(name)!.blocks.map((block) => block.id);
  session.approveAll(session.findFile('b.ts')!.blocks);
  session.approve(ids('c.ts')[0]!);
  assert.deepEqual(fileNextTo(session, 'a.ts', 1, false), { path: 'c.ts', blockId: ids('c.ts')[1] });
  assert.deepEqual(fileNextTo(session, 'a.ts', 1, true), { path: 'b.ts', blockId: ids('b.ts')[0] });
  assert.deepEqual(fileNextTo(session, 'c.ts', -1, false), { path: 'a.ts', blockId: ids('a.ts')[1] });
  assert.equal(fileNextTo(session, 'd.ts', 1, true), null);
  session.approveAll(session.findFile('a.ts')!.blocks);
  const view = await panelState(session, new Highlighter(), 'c.ts');
  assert.deepEqual([view.hasPrevious, view.nextFile !== null], [false, true]);
  assert.equal((await panelState(session, new Highlighter(), 'c.ts', 3, true)).hasPrevious, true);
});

test('a project opened through a symbolic link keeps the paths it was opened with', async (t) => {
  const project = new Project(t);
  project.write('src/a.ts', 'one\n');
  project.write('src/deep/b.ts', 'one\n');
  project.commit('start');
  const link = (name: string, target: string) => {
    const place = path.join(project.root, '..', name);
    symlinkSync(path.join(project.root, target), place, 'junction');
    return place;
  };
  const whole = link('whole', '.');
  const plain = await findRepository(project.root);
  assert.equal(plain!.root, plain!.realRoot);

  // Also when a folder inside it is the one that was opened.
  for (const folder of [whole, path.join(whole, 'src', 'deep')]) {
    const repository = await findRepository(folder);
    assert.deepEqual([repository!.root, repository!.realRoot], [whole, plain!.realRoot]);
    assert.equal(await hasGitFolder(folder), true);
  }
  assert.equal(await hasGitFolder(path.dirname(project.root)), false);
  // Above a link to a folder deep inside there is nothing of the project.
  assert.equal(await hasGitFolder(link('deeper', 'src/deep')), true);
  assert.equal((await findRepository(link('deep', 'src/deep')))!.root, plain!.realRoot);

  project.write('src/a.ts', 'two\n');
  const { files } = await readSnapshot((await findRepository(whole))!, 'HEAD');
  assert.deepEqual(files.map((file) => file.path), ['src/a.ts']);
});
