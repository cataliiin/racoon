import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { block, blocks, fn, Project } from './project.ts';

test('sees modified, new, deleted and renamed files without touching the index', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.write('gone.ts', fn('gone'));
  project.write('old name.ts', fn('kept') + fn('same'));
  project.commit('start');
  project.edit('a.ts', 'step3("two")', 'changed("two")');
  project.write('nou/fișier "ciudat".ts'.replaceAll('"', "'"), fn('fresh'));
  project.git('rm', '-q', 'gone.ts');
  project.git('mv', 'old name.ts', 'new name.ts');
  const index = path.join(project.root, '.git', 'index');
  const before = readFileSync(index);

  const session = await project.open();
  assert.deepEqual(
    session.snapshot.files.map((file) => [file.path, file.status, file.oldPath]),
    [
      ['a.ts', 'modified', undefined],
      ['gone.ts', 'deleted', undefined],
      ['new name.ts', 'modified', 'old name.ts'],
      ["nou/fișier 'ciudat'.ts", 'added', undefined],
    ],
  );
  assert.equal(block(session, 'two()').change, 'modified');
  assert.equal(block(session, 'fresh()').change, 'added');
  assert.deepEqual(readFileSync(index), before);
});

test('works before the first commit', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('first'));
  const session = await project.open();
  assert.deepEqual(blocks(session).map((b) => b.label), ['first()']);
  assert.equal(session.approve(blocks(session)[0]!.id), true);
  project.commit('first');
  await session.refresh();
  assert.equal(blocks(session).length, 0);
});

test('changes without lines still get a block', async (t) => {
  const project = new Project(t);
  project.write('image.bin', Buffer.from([0, 1, 2, 3]));
  project.write('run.sh', 'echo hi\n');
  project.commit('start');
  project.write('image.bin', Buffer.from([0, 1, 2, 4]));
  project.write('empty.txt', '');
  project.git('update-index', '--chmod=+x', 'run.sh');
  if (process.platform !== 'win32') chmodSync(path.join(project.root, 'run.sh'), 0o755);
  const session = await project.open();
  const notes = Object.fromEntries(blocks(session).map((b) => [b.path, b.note]));
  assert.equal(notes['image.bin'], 'Binary file changed');
  assert.equal(notes['empty.txt'], 'New empty file');
  assert.match(notes['run.sh']!, /Permissions/);

  const image = blocks(session).find((b) => b.path === 'image.bin')!;
  session.approve(image.id);
  assert.equal(session.status(image), 'ok');
  project.write('image.bin', Buffer.from([0, 1, 2, 5]));
  await session.refresh();
  const changed = blocks(session).find((b) => b.path === 'image.bin')!;
  assert.equal(session.status(changed), 'needs_review');
});

test('files with merge conflicts are listed', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.git('checkout', '-q', '-b', 'side');
  project.edit('a.ts', 'original', 'side');
  project.commit('side');
  project.git('checkout', '-q', 'main');
  project.edit('a.ts', 'original', 'main');
  project.commit('main');
  assert.throws(() => project.git('merge', 'side'));
  const session = await project.open();
  assert.ok(blocks(session).some((b) => b.lines.some((line) => line.text.startsWith('<<<<<<<'))));
});

test('the user\'s own diff settings do not change the list', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one') + fn('two'));
  project.commit('start');
  project.git('config', 'diff.noprefix', 'true');
  project.git('config', 'diff.context', '50');
  project.git('config', 'color.ui', 'always');
  project.git('config', 'diff.renames', 'false');
  project.edit('a.ts', 'step3("one")', 'x("one")');
  project.edit('a.ts', 'step5("two")', 'x("two")');
  const session = await project.open();
  assert.deepEqual(blocks(session).map((b) => b.label), ['one()', 'two()']);
});

test('invalid UTF-8 bytes that look alike are still different versions', async (t) => {
  const project = new Project(t);
  project.write('a.txt', 'start\n');
  project.commit('start');
  project.write('a.txt', Buffer.from([0x61, 0xff, 0x0a]));
  const session = await project.open();
  session.approve(blocks(session)[0]!.id);
  project.write('a.txt', Buffer.from([0x61, 0xfe, 0x0a]));
  await session.refresh();
  assert.equal(session.status(blocks(session)[0]!), 'needs_review');
});

test('a type change and a file untracked again appear once each', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one'));
  project.commit('start');
  project.git('rm', '-q', '--cached', 'a.ts');
  project.edit('a.ts', 'original', 'changed');
  const session = await project.open();
  assert.deepEqual(session.snapshot.files.map((f) => [f.path, f.status]), [['a.ts', 'modified']]);
});

test('a block covering several functions names them all', async (t) => {
  const project = new Project(t);
  const small = (name: string, body: string) => `function ${name}() {\n  ${body}();\n}\n\n`;
  // There is no parser for the first one.
  for (const name of ['a.dart', 'b.ts']) project.write(name, small('one', 'x') + small('two', 'x'));
  project.commit('start');
  for (const name of ['a.dart', 'b.ts']) project.write(name, small('one', 'y') + small('two', 'y'));
  const session = await project.open();
  assert.deepEqual(blocks(session).map((b) => `${b.path} ${b.label}`), ['a.dart one(), two()', 'b.ts one()', 'b.ts two()']);
});
