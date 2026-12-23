import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recentCommits, unpushedBase } from '../../src/git/history.ts';
import { Highlighter, panelState } from '../../src/session/viewModel.ts';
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

test('a file counts as OK only when all its blocks are', async (t) => {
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
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).file?.canComment, false, 'what is OK takes no comment');
  session.withdrawApproval(first!.id);
  assert.equal((await panelState(session, new Highlighter(), 'a.ts')).file?.canComment, true);
});
