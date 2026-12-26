import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { currentCode } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { block, blocks, fn, Project, statuses } from './project.ts';

const long = (name: string, count: number) =>
  `function ${name}() {\n${Array.from({ length: count - 2 }, (_, index) => `  ${name}Step${index}();\n`).join('')}}\n\n`;

async function changed(t: TestContext, old: string, now: string, name = 'a.ts'): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write(name, old);
  project.commit('start');
  project.write(name, now);
  return { project, session: await project.open() };
}
const shape = (session: ReviewSession) => blocks(session).map(({ label, newCount, isFunction }) => `${label} ${newCount}${isFunction ? ' whole' : ''}`);

test('a change in a short function shows the whole function, once', async (t) => {
  const old = `import a from 'a';\n\n// Docs.\n${fn('one')}${fn('two')}`;
  const { session } = await changed(t, old, old.replace('step0("one")', 'x()').replace('"original";\n}\n\nfunction two', '"new";\n}\n\nfunction two'));
  assert.deepEqual(shape(session), ['one() 12 whole']);
  const [only] = blocks(session);
  assert.equal(currentCode(only!)[0], '// Docs.');
  assert.equal(currentCode(only!).at(-1), '}');
  const { file } = await panelState(session, new Highlighter(), 'a.ts');
  assert.equal(file!.blocks[0]!.lines.length, 14, 'nothing is left out, whatever the lines around');
});

test('up to 64 lines; a longer function stays a few lines around the change', async (t) => {
  const old = long('a', 64) + long('b', 65);
  const { session } = await changed(t, old, old.replace('aStep20()', 'x()').replace('bStep20()', 'x()'));
  assert.deepEqual(shape(session), ['a() 64 whole', 'b() 7']);
});

test('what is inside a function that is read as a whole has no block of its own', async (t) => {
  const inner = '  function inner() {\n    c();\n    d();\n  }\n';
  const old = long('a', 60).replace('  aStep20();\n', `  aStep20();\n${inner}`);
  const { session } = await changed(t, old, old.replace('c()', 'x()'));
  assert.deepEqual(shape(session), ['a() 64 whole']);
});

test('code outside functions, and other languages, stay as they were', async (t) => {
  const old = `const LIMIT = 1;\n\n${fn('one')}const OTHER = 1;\n`;
  assert.deepEqual(shape((await changed(t, old, old.replace('LIMIT = 1', 'LIMIT = 2'))).session), ['null 4']);
  // The lines around stop where the function starts.
  assert.deepEqual(shape((await changed(t, old, old.replace('LIMIT = 1', 'LIMIT = 2').replace('step3("one")', 'x()'))).session), ['null 2', 'one() 11 whole']);
  assert.deepEqual(shape((await changed(t, fn('one'), fn('one').replace('step3("one")', 'x()'), 'a.dart')).session), ['one() 7']);
});

test('in a class each method is on its own', async (t) => {
  const method = (name: string) => `  ${name}() {\n    ${name}Go();\n    return 1;\n  }\n`;
  const old = `class Cart {\n  total = 1;\n\n${method('one')}\n${method('two')}}\n`;
  const { session } = await changed(t, old, old.replace('oneGo', 'x').replace('twoGo', 'y'));
  assert.deepEqual(shape(session), ['Cart.one() 4 whole', 'Cart.two() 4 whole']);
  // New as a whole, it is read as one.
  assert.deepEqual(shape((await changed(t, fn('z'), `${fn('z')}${old}`)).session), ['Cart 13 whole']);
});

test('functions that are written again together have the limit too', async (t) => {
  const functions = (step: string) => Array.from({ length: 6 }, (_, index) => `function f${index}() {\n${`  ${step}${index}();\n`.repeat(9)}}\n`).join('');
  const rest = long('z', 200);
  const { session } = await changed(t, rest + functions('a'), rest + functions('b').replaceAll('function f', 'function g'));
  assert.ok(blocks(session).every(({ isFunction, newCount }) => !isFunction || newCount <= 64), shape(session).join());
});

test('Ok holds for a function while the others change, and falls when it changes anywhere', async (t) => {
  const old = fn('one') + fn('two') + fn('three');
  const { project, session } = await changed(t, old, old.replaceAll('step3', 'x'));
  session.approve(block(session, 'one()').id);
  session.approve(block(session, 'three()').id);
  project.edit('a.ts', 'step5("two")', 'more("two")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():ok', 'two():needs_review', 'three():ok']);
  project.edit('a.ts', 'step7("one")', 'more("one")');
  await session.refresh();
  assert.deepEqual(statuses(session), ['one():needs_review', 'two():needs_review', 'three():ok']);
});

test('new functions next to each other are reviewed, commented and put back one by one', async (t) => {
  const old = fn('one') + fn('last');
  const one = fn('one').replace('step0', 'x');
  const now = one + fn('two') + fn('two') + fn('three') + fn('last');
  const { project, session } = await changed(t, old, now);
  assert.deepEqual(blocks(session).map(({ label }) => label), ['one()', 'two()', 'two()', 'three()']);
  assert.equal(new Set(blocks(session).map(({ id }) => id)).size, 4);
  session.approve(blocks(session)[1]!.id);
  assert.deepEqual(statuses(session).map((item) => item.split(':')[1]), ['needs_review', 'ok', 'needs_review', 'needs_review'], 'a copy is not Ok with it');

  session.saveComment(block(session, 'three()').id, 'why?');
  project.edit('a.ts', 'step1("three")', 'x("three")');
  await session.refresh();
  assert.equal(session.blockOf(session.drafts[0]!)?.label, 'three()');

  const withThree = project.read('a.ts');
  project.write('a.ts', one + fn('two') + fn('two') + fn('last'));
  await session.refresh();
  assert.equal(session.looseThreads('a.ts').length, 1, 'when it is gone, its comment does not go to the function above');
  project.write('a.ts', withThree);
  await session.refresh();

  assert.equal(await session.revert(block(session, 'three()').id), 'reverted');
  assert.equal(project.read('a.ts'), one + fn('two') + fn('two') + fn('last'));
});

test('a change is not cut where a part of it could not be put back alone', async (t) => {
  // Git takes the end of the new function for the end of the old one.
  const mixed = await changed(t, fn('one') + fn('last'), fn('one', 'changed') + fn('two') + fn('last'));
  assert.deepEqual(shape(mixed.session), ['one(), two() 23 whole']);
  // The function is in the middle of an object that is new too.
  const inside = `const a = {\n${'  b: 1,\n'.repeat(5)}  run() {\n    c();\n    d();\n  },\n  e: 1,\n};\n`;
  const object = await changed(t, fn('one'), fn('one') + inside);
  assert.deepEqual(blocks(object.session).map(({ isFunction }) => isFunction), [undefined]);
});

test('the message leaves out what did not change in a function, never the change', async (t) => {
  const old = long('a', 40);
  const { session } = await changed(t, old, old.replace('aStep10()', 'x()').replace('aStep30()', 'y()'));
  session.saveComment(blocks(session)[0]!.id, 'why?');
  const message = session.preview();
  assert.match(message, /## 1\. `a\.ts` · a\(\) · lines 1-40/);
  assert.match(message, /\n-  aStep10\(\);\n\+  x\(\);\n/);
  assert.match(message, /\n-  aStep30\(\);\n\+  y\(\);\n/);
  assert.match(message, /@@ \d+ lines left out, see the file @@/);
  assert.doesNotMatch(message, /aStep20/);
});

test('Windows line endings and a file without a last newline', async (t) => {
  const old = (fn('one') + fn('two')).trimEnd().replaceAll('\n', '\r\n');
  const { project, session } = await changed(t, old, old.replaceAll('step3', 'x'));
  assert.deepEqual(shape(session), ['one() 11 whole', 'two() 11 whole']);
  for (const label of ['one()', 'two()']) assert.equal(await session.revert(block(session, label).id), 'reverted');
  assert.equal(project.read('a.ts'), old);
});
