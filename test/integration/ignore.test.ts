import assert from 'node:assert/strict';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { allBlocks } from '../../src/core/types.ts';
import { findRepository } from '../../src/git/history.ts';
import { matchIgnored } from '../../src/git/ignore.ts';
import { IgnoreRules, ruleFor } from '../../src/session/rules/ignoreRules.ts';
import { ReviewSession } from '../../src/session/session.ts';
import { Store } from '../../src/session/store.ts';
import { fn, Project } from './project.ts';

async function open(project: Project): Promise<{ session: ReviewSession; rules: IgnoreRules }> {
  const store = new Store(project.stateFile);
  const rules = new IgnoreRules(path.join(path.dirname(project.stateFile), 'racoon-ignore'));
  const { state } = await store.load();
  const session = new ReviewSession((await findRepository(project.root))!, state, store, rules);
  await session.refresh();
  return { session, rules };
}

const lists = ({ snapshot, ignored }: ReviewSession) =>
  [snapshot.files.map((file) => file.path).sort(), ignored.map((file) => file.path).sort()];

function changed(t: TestContext): Project {
  const project = new Project(t);
  for (const name of ['src/a.ts', 'dist/a.ts', 'dist/gone.ts', 'dist/deep/b.ts']) project.write(name, fn(name));
  project.commit('start');
  for (const name of ['src/a.ts', 'dist/a.ts', 'dist/deep/b.ts']) project.edit(name, 'step3', 'x');
  project.git('rm', '-q', 'dist/gone.ts');
  project.write('dist/new.ts', 'new\n');
  return project;
}

test('rules are matched as Git does, whatever the names and line endings', async () => {
  const rules = '# note\r\n dist/\r\nout/\r\n*.g.dart\r\n/gen/*\r\n!/gen/keep.ts\r\n';
  const names = ['out/x/y.js', 'in/out/z', 'a.g.dart', 'gen/a.ts', 'gen/keep.ts', 'out.ts', 'ș ț.ts'];
  assert.deepEqual([...await matchIgnored(rules, names)], [['out/x/y.js', 3], ['in/out/z', 3], ['a.g.dart', 4], ['gen/a.ts', 5]]);
  assert.equal((await matchIgnored('# only a note\n', names)).size, 0);

  const odd = ['a[1].ts', '#a', '!b', ':c', 'ș ț.ts', 'end ', 'x{y}.ts', 'd e/f.ts'];
  for (const name of odd) {
    const matched = await matchIgnored(`${ruleFor({ path: name, folder: false })}\n`, [...odd, 'a1.ts']);
    assert.deepEqual([...matched.keys()], [name]);
  }
});

test('ignored files leave the review, deleted and new ones too, and come back with what was decided', async (t) => {
  const project = changed(t);
  const { session, rules } = await open(project);
  session.approve(session.findFile('dist/a.ts')!.blocks[0]!.id);
  assert.deepEqual(session.progress(), { done: 1, total: 5 });
  await rules.ignore([{ path: 'dist', folder: true }]);
  await session.refresh();
  assert.deepEqual(lists(session), [['src/a.ts'], ['dist/a.ts', 'dist/deep/b.ts', 'dist/gone.ts', 'dist/new.ts']]);
  assert.deepEqual(session.progress(), { done: 0, total: 1 });
  assert.equal(session.nextToReview(session.snapshot.files[0]!.blocks[0]!.id)?.path, 'src/a.ts');
  assert.equal(project.git('status', '--short').includes('racoon'), false);

  await session.flush();
  const again = await open(project);
  assert.equal(again.session.ignored.length, 4, 'the rules survive a restart');
  assert.equal(await again.rules.stop([{ path: 'dist', folder: true }]), null);
  await again.session.refresh();
  assert.equal(again.session.ignored.length, 0);
  assert.equal(again.session.isFileOk('dist/a.ts'), true);
  assert.deepEqual(again.session.progress(), { done: 1, total: 5 });
});

test('a file with comments is ignored only after they are gone', async (t) => {
  const { session, rules } = await open(changed(t));
  const block = session.findFile('dist/a.ts')!.blocks[0]!;
  session.saveDraft(block.id, { comment: 'why?' });
  await rules.ignore([{ path: 'dist/a.ts', folder: false }]);
  await session.refresh();
  assert.equal(session.ignored.length, 0);
  assert.equal(session.isKeptForComments('dist/a.ts'), true);
  assert.equal(session.status(block), 'draft');

  const draft = session.discard(session.drafts[0]!.id)!;
  await session.refresh();
  assert.deepEqual(session.ignored.map((file) => file.path), ['dist/a.ts']);
  // Undo brings the file back along with the comment, on the same block.
  assert.equal(session.restoreDraft(draft), true);
  assert.equal(session.blockOf(draft)?.id, block.id);
  assert.equal(session.ignored.length, 0);
});

test('a file can be taken out of a wider rule, or the rule is pointed out', async (t) => {
  const { session, rules } = await open(changed(t));
  await rules.write('/dist/*.ts\n/dist/deep/\n');
  assert.equal(await rules.stop([{ path: 'dist/a.ts', folder: false }]), null);
  assert.equal(await rules.read(), '/dist/*.ts\n/dist/deep/\n!/dist/a.ts\n');
  // Git cannot make an exception inside an ignored folder.
  assert.equal(await rules.stop([{ path: 'dist/deep/b.ts', folder: false }]), 2);
  assert.equal(await rules.read(), '/dist/*.ts\n/dist/deep/\n!/dist/a.ts\n');
  await session.refresh();
  assert.deepEqual(lists(session)[0], ['dist/a.ts', 'src/a.ts']);
  await rules.ignore([{ path: 'dist/a.ts', folder: false }]);
  await session.refresh();
  assert.deepEqual(lists(session)[0], ['src/a.ts']);
  assert.equal(allBlocks(session.snapshot).length, 1);
});

test('what .gitignore leaves out never shows up, unless Git has the file anyway', async (t) => {
  const project = new Project(t);
  project.write('kept.log', 'one\n');
  project.commit('start');
  project.write('.gitignore', '*.log\n');
  project.commit('rules');
  project.write('kept.log', 'two\n');
  project.write('new.log', 'new\n');
  const { session } = await open(project);
  assert.deepEqual(lists(session), [['kept.log'], []]);
});

test('the explanations in the rules file are brought up to date, the rules stay', async (t) => {
  const { rules } = await open(changed(t));
  await rules.prepare();
  const text = await rules.read();
  assert.match(text, /\.gitignore already leaves out/);
  const old = `${text.split('\n').filter((line) => !/^#$|already leaves out|be repeated here/.test(line)).join('\n')}/dist/\n`;
  await rules.write(old);
  await rules.prepare();
  assert.equal(await rules.read(), `${text}/dist/\n`);
  await rules.write('# mine\n/dist/\n');
  await rules.prepare();
  assert.equal(await rules.read(), '# mine\n/dist/\n', 'a file changed by hand is left alone');
});
