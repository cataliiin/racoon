import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { inTurns } from '../../src/core/util/limit.ts';
import { register } from '../../src/git/snapshot.ts';
import { Store } from '../../src/session/store.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { block, blocks, fn, Project } from './project.ts';

/** Makes a file unreadable, the way one kept open by another program is. */
function lock(t: TestContext, file: string): () => void {
  const everyone = '*S-1-1-0';
  const windows = process.platform === 'win32';
  if (windows) execFileSync('icacls', [file, '/deny', `${everyone}:(R)`], { stdio: 'pipe' });
  else chmodSync(file, 0);
  let isLocked = true;
  const unlock = () => {
    if (!isLocked) return;
    isLocked = false;
    if (windows) execFileSync('icacls', [file, '/remove:d', everyone], { stdio: 'pipe' });
    else chmodSync(file, 0o644);
  };
  t.after(unlock);
  return unlock;
}

test('a new file with very many lines does not stop the review', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.write('data.csv', 'a,b\n'.repeat(150_000));
  project.edit('a.ts', 'step3("one")', 'changed("one")');
  const session = await project.open();
  assert.deepEqual(session.snapshot.files.map(({ path: name }) => name), ['a.ts', 'data.csv']);

  // The page shows only as much as it can, and says so.
  const { file } = await panelState(session, new Highlighter(), 'data.csv');
  const [shown] = file!.blocks;
  assert.deepEqual([shown!.lines.length, shown!.added], [20_001, 150_000]);
  assert.match(shown!.lines.at(-1)!.spans[0]![0], /130000 more lines, too many to show here/);
});

test('files too large to compare are listed without their lines', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.write('huge.log', 'x'.repeat(99).concat('\n').repeat(210_000));
  const session = await project.open();
  assert.deepEqual(blocks(session).map(({ path: name, kind, note }) => [name, kind, note]), [['huge.log', 'meta', 'New file, too large to show']]);

  // What can be played says by itself whether it is too large.
  project.write('film.mp4', Buffer.alloc(21_000_000));
  await session.refresh();
  assert.equal((await panelState(session, new Highlighter(), 'film.mp4')).file!.blocks[0]!.note, null);
});

test('files that cannot be read are listed, and do not hide the others', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.write('date șterse.txt', 'old\n');
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'changed("one")');
  project.write('date șterse.txt', 'new content\n');
  project.write('locked.db', 'x\n');
  const unlock = [lock(t, path.join(project.root, 'date șterse.txt')), lock(t, path.join(project.root, 'locked.db'))];
  if (process.getuid?.() === 0) return t.skip('root can read everything');

  const session = await project.open();
  const note = (name: string) => session.findFile(name)?.blocks.map((item) => item.note);
  assert.deepEqual(session.snapshot.files.map((file) => [file.path, file.status]), [
    ['a.ts', 'modified'], ['date șterse.txt', 'modified'], ['locked.db', 'added'],
  ]);
  assert.match(note('date șterse.txt')![0]!, /^File that cannot be read now/);
  assert.match(note('locked.db')![0]!, /^New file that cannot be read now/);

  // An Ok on a file nobody could read says nothing about its content.
  for (const item of blocks(session)) session.approve(item.id);
  for (const free of unlock) free();
  await session.refresh();
  assert.deepEqual(blocks(session).map((item) => [item.path, session.status(item)]), [
    ['a.ts', 'ok'], ['date șterse.txt', 'needs_review'], ['locked.db', 'needs_review'],
  ]);
  return undefined;
});

test('a file deleted while the list is made does not stop the others', async (t) => {
  const project = new Project(t);
  project.write('here.txt', 'x\n');
  const env = { GIT_INDEX_FILE: path.join(project.root, '..', 'index') };
  await register(project.root, ['gone.txt', 'here.txt'], env);
  assert.equal(execFileSync('git', ['ls-files'], { cwd: project.root, encoding: 'utf8', env: { ...process.env, ...env } }), 'here.txt\n');
});

test('a file written again after it was compared does not lend its content to the old version', async (t) => {
  const project = new Project(t);
  project.write('a.md', '# One\n');
  project.commit('start');
  project.write('a.md', '# Two\n');
  const session = await project.open();
  const highlighter = new Highlighter();
  const title = async () => JSON.stringify((await panelState(session, highlighter, 'a.md', undefined, false, 'changes', true)).file!.blocks.map(({ preview }) => preview));
  project.write('a.md', '# Three\n');
  assert.doesNotMatch(await title(), /Three/);
  project.write('a.md', '# Two\n');
  assert.match(await title(), /Two/);
});

test('a git.exe in the project does not run instead of Git', { skip: process.platform !== 'win32' }, async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'changed("one")');
  copyFileSync(path.join(process.env['SystemRoot']!, 'System32', 'whoami.exe'), path.join(project.root, 'git.exe'));
  // With this set, Windows would not look in the project anyway.
  const name = 'NoDefaultCurrentDirectoryInExePath';
  const before = process.env[name];
  delete process.env[name];
  t.after(() => {
    if (before !== undefined) process.env[name] = before;
  });
  const session = await project.open();
  assert.deepEqual(session.snapshot.files.map(({ path: file }) => file), ['a.ts', 'git.exe']);
});

test('the old version of a file is read once for the page', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.write('b.ts', fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'changed("one")');
  project.edit('b.ts', 'step3("two")', 'changed("two")');
  const session = await project.open();
  const highlighter = new Highlighter();
  const [a, b] = session.snapshot.files;
  const lines = await highlighter.oldLines(session, a!);
  assert.equal(lines.join('\n'), fn('one').replace(/\n$/, ''));
  assert.equal(await highlighter.oldLines(session, a!), lines);
  assert.equal((await highlighter.oldLines(session, b!)).join('\n'), fn('two').replace(/\n$/, ''));
});

test('a file decided as a whole is looked at once, however many blocks it has', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'changed("one")');
  project.write('new.ts', Array.from({ length: 30 }, (_, index) => fn(`f${index}`)).join('\n'));
  const session = await project.open();
  const parts = session.findFile('new.ts')!.blocks;
  const [old] = session.findFile('a.ts')!.blocks;
  assert.ok(parts.length >= 30);
  session.approveAll(parts.slice(1));
  session.approve(old!.id);
  let looks = 0;
  const real = session.pieceStatus.bind(session);
  session.pieceStatus = (part) => {
    looks++;
    return real(part);
  };
  // One part left keeps all of the file open.
  assert.deepEqual(session.filterOk(blocks(session), false), parts);
  assert.deepEqual(session.filterOk(blocks(session), true), [old]);
  assert.equal(looks, 4);
});

test('nothing is written to disk when nothing has changed', async (t) => {
  const project = new Project(t);
  const store = new Store(project.stateFile);
  const { state } = await store.load();
  await store.save(state);
  const before = statSync(project.stateFile, { bigint: true }).mtimeNs;
  await store.save(state);
  assert.equal(statSync(project.stateFile, { bigint: true }).mtimeNs, before);
  state.keepNote = true;
  await store.save(state);
  assert.equal((await new Store(project.stateFile).load()).state.keepNote, true);
});

test('hundreds of blocks are approved and taken back together', async (t) => {
  const project = new Project(t);
  project.write('many.ts', Array.from({ length: 300 }, (_, i) => fn(`f${i}`)).join(''));
  const session = await project.open();
  session.approveAll(blocks(session));
  assert.equal(session.status(block(session, 'f299()')), 'ok');
  session.withdrawAll(blocks(session));
  assert.deepEqual(session.progress(), { done: 0, total: 1 });
});

test('work is done a few at a time and stays in order', async () => {
  let [running, most] = [0, 0];
  const results = await inTurns([5, 1, 4, 2, 3], 2, async (item) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, item));
    running--;
    return item * 2;
  });
  assert.deepEqual([results, most], [[10, 2, 8, 4, 6], 2]);
});
