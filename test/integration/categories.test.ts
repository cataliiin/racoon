import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { findRepository } from '../../src/git/history.ts';
import { Categories, type Category } from '../../src/session/rules/categories.ts';
import { DEFAULT_CATEGORIES } from '../../src/session/rules/defaultCategories.ts';
import { ReviewSession } from '../../src/session/session.ts';
import { Store } from '../../src/session/store.ts';
import { fileNextTo, filterView } from '../../src/session/view/files.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { restHidden } from '../../src/session/view/words.ts';
import { fn, Project } from './project.ts';

function categoriesOf(project: Project): Categories {
  return new Categories(path.join(path.dirname(project.stateFile), 'categories'));
}

async function open(project: Project, categories = categoriesOf(project)): Promise<ReviewSession> {
  const store = new Store(project.stateFile);
  const { state } = await store.load();
  const session = new ReviewSession((await findRepository(project.root))!, state, store, null, categories);
  await session.refresh();
  assert.equal(session.error, null);
  return session;
}

function changed(t: TestContext): Project {
  const project = new Project(t);
  project.write('src/a.ts', fn('a'));
  project.commit('start');
  project.edit('src/a.ts', 'step3', 'x');
  project.write('README.md', '# Title\n');
  project.write('docs/b.md', '# More\n');
  project.write('src/z.ts', fn('z'));
  project.write('data.json', '{}\n');
  project.write('odd.xyz', 'odd\n');
  return project;
}

const names = (list: readonly Category[]) => list.map(({ name }) => name);
const idsOf = (session: ReviewSession, file: string) => [...session.categoriesOf(file).keys()];

test('the default rules know the usual files, whatever the case of their names', async (t) => {
  const categories = categoriesOf(new Project(t));
  const expected: Record<string, string[]> = {
    'src/deep/A.TS': ['code'], 'a.test.ts': ['code'], 'Dockerfile': ['code'], 'CMakeLists.txt': ['code'], 'n.ipynb': ['code'],
    'README.md': ['docs'], 'LICENSE': ['docs'], 'notes.txt': ['docs'],
    'package.json': ['data'], '.env.local': ['data'], 'yarn.lock': ['data'], 'requirements-dev.txt': ['data'], '.gitignore': ['data'], '.eslintrc': ['data'], '.eslintrc.js': ['code'],
    'img/Logo.PNG': ['media'], 'a.svg': ['media'], 'f.woff2': ['media'],
    'a.xyz': [], 'bin/tool': [],
  };
  const sorted = await categories.sort(Object.keys(expected));
  for (const [file, ids] of Object.entries(expected)) assert.deepEqual([...(sorted.get(file) ?? new Map<string, number>()).keys()], ids, file);
  assert.deepEqual(names(await categories.list()), ['Code', 'Docs', 'Data & Config', 'Media']);
});

test('the filter limits what is shown and where to go, not what counts', async (t) => {
  const project = changed(t);
  const session = await open(project);
  assert.deepEqual(session.categories.map(({ id }) => id), ['code', 'docs', 'data', 'media', 'other']);
  assert.deepEqual(idsOf(session, 'odd.xyz'), ['other']);
  assert.equal(filterView(session), null);
  const { total } = session.progress();

  session.setFilter(['docs', 'other']);
  assert.deepEqual(filterView(session), { label: 'Docs + Other', left: 3, hidden: '1 block and 2 files' });
  assert.equal(session.progress().total, total);
  const visited: string[] = [];
  for (let next = session.nextToReview(); next; next = session.nextToReview()) {
    visited.push(next.path);
    session.approve(next.id);
  }
  assert.deepEqual(visited.sort(), ['README.md', 'docs/b.md', 'odd.xyz']);
  assert.equal(filterView(session)!.left, 0);
  assert.equal(restHidden(filterView(session)!.hidden), '1 block and 2 files hidden');
  assert.equal(restHidden(null), 'the rest is Ok');

  // A file that is open stays open; only the way to the others changes.
  const panel = await panelState(session, new Highlighter(), 'src/a.ts', undefined, true);
  assert.equal(panel.file?.path, 'src/a.ts');
  assert.deepEqual([panel.fileIndex, panel.fileCount], [-1, 3]);
  assert.deepEqual([panel.hasPrevious, panel.nextFile !== null], [true, true]);
  for (const by of [1, -1] as const) assert.equal(session.isShown(fileNextTo(session, 'src/a.ts', by, true)!.path), true);

  session.setFilter(['media']);
  assert.equal((await panelState(session, new Highlighter(), null)).file, null);
  assert.equal(session.nextToReview(), undefined);
  await session.setScope({ kind: 'uncommitted' });
  assert.equal(session.filter.size, 0, 'another review starts without a filter');
});

test('a file can be in several categories, and new rules count at once', async (t) => {
  const categories = categoriesOf(new Project(t));
  const session = await open(changed(t), categories);
  const mine = (await categories.create('  My   API '))!;
  assert.deepEqual(mine, { id: 'my-api', name: 'My API' });
  await categories.add(mine.id, ['/src/', '*.json']);
  await session.sortAgain();
  assert.deepEqual(idsOf(session, 'src/a.ts'), ['code', 'my-api']);
  const line = session.categoriesOf('data.json').get('my-api')!;
  assert.equal((await categories.rules(mine.id)).split('\n')[line - 1], '*.json');

  session.setFilter(['docs', 'my-api']);
  assert.deepEqual(['src/a.ts', 'README.md', 'data.json', 'odd.xyz'].map((file) => session.isShown(file)), [true, true, true, false]);
  await categories.write(mine.id, '*.json\n!data.json\n');
  await session.sortAgain();
  assert.equal(session.isShown('data.json'), false);
  await categories.add(mine.id, ['data.json']);
  assert.equal(await categories.rules(mine.id), '*.json\ndata.json\n', 'an exception for the same file goes away');

  await categories.remove(mine.id);
  await session.sortAgain();
  assert.deepEqual([...session.filter], ['docs'], 'a deleted category leaves the filter');
});

test('categories are renamed, moved, deleted and brought back', async (t) => {
  const project = new Project(t);
  const categories = categoriesOf(project);
  for (const taken of ['', '  ', 'code', 'OTHER']) assert.equal(await categories.create(taken), null, taken);
  const first = (await categories.create('Con'))!;
  const second = (await categories.create('con!'))!;
  assert.notEqual(first.id, second.id);
  assert.match(first.id, /^con-files$/, 'Windows cannot have a file named con');
  assert.equal((await categories.create('测试'))!.id, 'category');
  assert.equal(await categories.rename(first.id, 'Docs'), false);
  assert.equal(await categories.rename(first.id, 'Assets'), true);
  await categories.move(first.id, -1);
  await categories.move('code', -1);
  assert.deepEqual(names(await categories.list()), ['Code', 'Docs', 'Data & Config', 'Assets', 'Media', 'con!', '测试']);

  await categories.write('docs', '*.only\n');
  const deleted = (await categories.remove('docs'))!;
  assert.equal(existsSync(categories.fileOf('docs')), false);
  await categories.write('docs', 'typed too late\n');
  assert.equal(existsSync(categories.fileOf('docs')), false);
  assert.equal(names(await categoriesOf(project).list()).includes('Docs'), false, 'it stays deleted');
  await categories.restore(deleted);
  assert.equal(names(await categories.list())[1], 'Docs');
  assert.equal(await categories.rules('docs'), '*.only\n');
  await categories.remove('media');
  await categories.restoreDefaults();
  assert.equal(names(await categories.list()).at(-1), 'Media');
  assert.equal(await categories.rules('docs'), '*.only\n');
});

test('default rules follow new versions until the user edits them', async (t) => {
  const project = new Project(t);
  const categories = categoriesOf(project);
  await categories.list();
  const index = path.join(categories.folder, 'categories.json');
  const original = (id: string) => DEFAULT_CATEGORIES.find((category) => category.id === id)!.rules;

  // As if an earlier version had written other rules.
  const older = categoriesOf(project);
  await older.write('code', '*.old\n');
  await older.write('docs', '*.mine\n');
  const { createHash } = await import('node:crypto');
  const stored = JSON.parse(readFileSync(index, 'utf8')) as { categories: { id: string; written: string }[] };
  for (const entry of stored.categories) entry.written = createHash('sha256').update('*.old\n').digest('hex').slice(0, 16);
  writeFileSync(index, JSON.stringify(stored));
  await categories.list();
  assert.equal(await categories.rules('code'), original('code'));
  assert.equal(await categories.rules('docs'), '*.mine\n');
  assert.deepEqual([categories.canReset('code', original('code')), categories.canReset('docs', '*.mine\n')], [false, true]);
  await categories.reset('docs');
  assert.equal(await categories.rules('docs'), original('docs'));

  await categories.write('docs', '*.mine\n');
  writeFileSync(index, 'damaged');
  assert.equal((await categories.list()).length, 4);
  assert.equal(await categories.rules('docs'), '*.mine\n', 'the rules survive a damaged list');
  assert.equal(readdirSync(categories.folder).some((file) => file.includes('.damaged-')), true);
});
