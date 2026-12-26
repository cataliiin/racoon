import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { changedPart, placeBlocks } from '../../src/core/edits/placeBlocks.ts';
import { currentCode } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { placeOf } from '../../src/session/view/words.ts';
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

test('C++: a method outside its class is read whole, in a namespace too', async (t) => {
  const method = (name: string) => `// Docs.\nint *Cart::${name}(int a) const\n{\n    ${name}Go();\n    return 0;\n}\n\n`;
  const old = `#include "cart.h"\n\nnamespace shop {\n\n${method('one')}${method('two')}}\n`;
  const { session } = await changed(t, old, old.replace('twoGo()', 'x()'), 'cart.cpp');
  assert.deepEqual(shape(session), ['Cart::two() 6 whole']);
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
  assert.match(message, /## 1\. `a\.ts` · a\(\) · whole block, lines 12-32/);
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

// --- The lines around a change stop where its function or class does ---

const read = (session: ReviewSession) => blocks(session).map(({ lines }) => lines.map(({ kind, text }) => `${{ context: ' ', added: '+', removed: '-' }[kind]}${text}`));
const DOCS = Array.from({ length: 6 }, (_, index) => `// Docs ${index}.\n`).join('');

test('a long function that is new has nothing of the ones next to it', async (t) => {
  const { session } = await changed(t, fn('one') + fn('two'), `${fn('one')}${DOCS}${long('big', 80)}${fn('two')}`);
  assert.deepEqual(shape(session), ['big() 87']);
  const [lines] = read(session);
  assert.equal(lines![0], '+// Docs 0.');
  assert.deepEqual(lines!.slice(-2), ['+}', '+']);
});

test('a deleted function is only its own lines, and can be put back', async (t) => {
  const old = fn('one') + DOCS + fn('gone') + fn('two');
  const { project, session } = await changed(t, old, fn('one') + fn('two'));
  const [gone] = blocks(session);
  assert.deepEqual([gone!.label, gone!.newCount, gone!.lines.length], ['gone()', 0, 18]);
  assert.ok(gone!.lines.every(({ kind }) => kind === 'removed'));
  session.saveComment(gone!.id, 'why?');
  assert.match(session.preview(), /· gone\(\) · whole block, after line 12\n/);

  project.commit('agent');
  await session.refresh();
  const where = () => session.whereabouts(session.looseThreads()[0]!)!.shown;
  assert.equal(where(), 'still deleted');
  project.write('a.ts', old);
  project.commit('back');
  await session.refresh();
  assert.equal(where(), 'back in the file, line 13');

  const again = await changed(t, old, fn('one') + fn('two'));
  assert.equal(await again.session.revert(blocks(again.session)[0]!.id), 'reverted');
  assert.equal(again.project.read('a.ts'), old);
});

test('blank lines left behind by a deleted function do not give it the name of the next one', async (t) => {
  for (const [name, one] of [['a.ts', (x: string) => `function ${x}() {\n  ${x}Go();\n}\n`], ['a.py', (x: string) => `def ${x}():\n    ${x}Go()\n    return 1\n`]] as const) {
    const [a, b, c] = ['a', 'b', 'c'].map(one);
    for (const left of ['\n\n\n\n\n']) {
      const { session } = await changed(t, `${a}\n${b}\n${c}`, `${a}${left}${c}`, name);
      assert.deepEqual(blocks(session).map(({ label }) => label), ['b()'], JSON.stringify(left));
    }
    const { project, session } = await changed(t, `${a}\n${b}\n${c}`, `${a}\n\n${c}`, name);
    assert.deepEqual(read(session), [b!.trimEnd().split('\n').map((line) => `-${line}`)], 'no blank line is taken out and put back');
    assert.equal(await session.revert(blocks(session)[0]!.id), 'reverted');
    assert.equal(project.read(name), `${a}\n${b}\n${c}`);
  }
});

test('a function whose comment was deleted is one block, with that change in it', async (t) => {
  const body = 'function one() {\n  go();\n}\n';
  for (const kept of ['', '// New.\n']) {
    const { session } = await changed(t, `a();\n\n// Old.\n${kept}${body}`, `a();\n\n${kept}${body}`);
    assert.deepEqual(blocks(session).map(({ label }) => label), ['one()']);
    assert.equal(read(session)[0]![0], '-// Old.');
  }
});

test('functions called by a sentence are read whole, like tests', async (t) => {
  const one = (name: string) => `  '${name}': async () => {\n    a();\n    b();\n    c();\n    d();\n    e();\n  },\n`;
  const old = `const tests = {\n${one('adds one')}${one('adds two')}};\n`;
  const { session } = await changed(t, old, old.replace('e();\n  },\n};', 'x();\n  },\n};'));
  assert.deepEqual(shape(session), ["'adds two' 7 whole"]);
});

test('a deleted method keeps the name of its class', async (t) => {
  const method = (name: string) => `  ${name}() {\n    ${name}Go();\n    return 1;\n  }\n`;
  const cart = (...names: string[]) => `class Cart {\n${names.map(method).join('')}}\n`;
  const { session } = await changed(t, cart('one', 'gone', 'two'), cart('one', 'two'));
  assert.deepEqual(blocks(session).map(({ label, newCount, oldCount }) => [label, newCount, oldCount]), [['Cart.gone()', 0, 4]]);
});

test('in a long function the lines around stop at its start and at its end', async (t) => {
  const old = fn('one') + long('big', 80) + fn('two');
  const around = async (from: string) => read((await changed(t, old, old.replace(from, 'x()'))).session)[0]!;
  assert.deepEqual(await around('bigStep0()'), [' function big() {', '-  bigStep0();', '+  x();', '   bigStep1();', '   bigStep2();', '   bigStep3();']);
  assert.deepEqual(await around('bigStep77()'), ['   bigStep74();', '   bigStep75();', '   bigStep76();', '-  bigStep77();', '+  x();', ' }']);
  assert.equal((await around('bigStep40()')).length, 8, 'in the middle there are three on each side');
});

test('the comment right above comes along whole, where the start of the function is in sight', async (t) => {
  const first = async (old: string, from: string, name?: string) => read((await changed(t, old, old.replace(from, 'x()'), name)).session)[0]![0];
  const old = `${fn('one')}${DOCS}${long('big', 80)}`;
  assert.equal(await first(old, 'bigStep0()'), ' // Docs 0.');
  assert.equal(await first(old, 'bigStep1()'), ' // Docs 0.');
  assert.equal(await first(old, 'bigStep3()'), '   bigStep0();', 'the start is further up');
  assert.equal(await first(`${fn('one')}${DOCS}\n${long('big', 80)}`, 'bigStep0()'), ' function big() {', 'a blank line sets it apart');
  assert.equal(await first(`${fn('one')}/**\n * One.\n *\n * Two.\n */\nclass Cart {\n  total = go();\n\n${'  a = 1;\n'.repeat(80)}}\n`, 'go()'), ' /**');
  assert.equal(await first(`a = 1\n\n# One.\n# Two.\n# Three.\n# Four.\ndef big():\n    go()\n${'    b()\n'.repeat(80)}`, 'go()', 'a.py'), ' # One.');
  // The change is in the first line itself.
  assert.equal(await first(old, 'big()'), ' // Docs 0.');
});

test('short declarations, classes and types have only their own lines', async (t) => {
  const around = async (code: string, from: string, to: string) => {
    const old = `${fn('one')}${code}\n${fn('two')}`;
    return read((await changed(t, old, old.replace(from, to))).session)[0]!;
  };
  assert.deepEqual(await around('const tiny = () => 1;\n', '=> 1', '=> 2'), ['-const tiny = () => 1;', '+const tiny = () => 2;']);
  assert.deepEqual(await around('interface Shape {\n  a: string;\n}\n', 'a: string', 'a: number'), [' interface Shape {', '-  a: string;', '+  a: number;', ' }']);
  assert.deepEqual(await around('// Cart.\nclass Cart {\n  total = 0;\n}\n', 'total = 0', 'total = 1'), [' // Cart.', ' class Cart {', '-  total = 0;', '+  total = 1;', ' }']);
});

test('changes near each other in two long functions are two blocks', async (t) => {
  const old = `${fn('one')}${long('a', 80)}${long('b', 80)}${fn('two')}`;
  const { session } = await changed(t, old, old.replace('aStep77()', 'x()').replace('bStep0()', 'y()'));
  assert.deepEqual(blocks(session).map(({ label }) => label), ['a()', 'b()']);
  const [a, b] = read(session);
  assert.deepEqual([a![0], a!.at(-1)], ['   aStep74();', ' }']);
  assert.deepEqual([b![0], b!.at(-1)], [' function b() {', '   bStep3();']);
});

test('blocks of one long function tell which part of it they are', async (t) => {
  const old = `${fn('one')}${DOCS}${long('big', 80)}${long('next', 90)}`;
  const places = async (...from: string[]) => {
    const { session } = await changed(t, old, from.reduce((text, item) => text.replace(item, 'x()'), old));
    return (await panelState(session, new Highlighter(), 'a.ts')).file!.blocks.map(({ title, place }) => `${title} ${place}`);
  };
  assert.deepEqual(await places('bigStep0()', 'bigStep30()', 'bigStep60()', 'nextStep50()'), [
    'big() change 1 of 3 · line 20 of an 80-line function',
    'big() change 2 of 3 · line 50 of an 80-line function',
    'big() change 3 of 3 · line 80 of an 80-line function',
    'next() line 151 of a 90-line function',
  ]);
  assert.deepEqual(await places('bigStep30()', 'bigStep77()', 'nextStep0()'), [
    'big() change 1 of 2 · line 50 of an 80-line function',
    'big() change 2 of 2 · line 97 of an 80-line function',
    'next() line 101 of a 90-line function',
  ]);
  // Whole functions, and what is new or deleted as a whole, are not parts.
  assert.deepEqual(await places('step3("one")'), ['one() line 5']);
  const { session } = await changed(t, fn('one'), old);
  assert.ok(blocks(session).every(({ part }) => part === undefined));
});

test('code without a name keeps the lines around it', async (t) => {
  const old = `${long('a', 80)}const LIMIT = 1;\n\n${long('b', 80)}`;
  const [lines] = read((await changed(t, old, old.replace('LIMIT = 1', 'LIMIT = 2'))).session);
  assert.deepEqual([lines![0], lines!.at(-1)], ['   aStep77();', '   bStep0();']);
  const css = 'a {\n  top: 0;\n}\n\nb {\n  top: 1;\n}\n\nc {\n  top: 2;\n}\n';
  assert.deepEqual(shape((await changed(t, css, css.replace('top: 1', 'top: 3'), 'a.css')).session), ['null 7']);
});

test('more lines around, by the setting, stay in the function too', async (t) => {
  const old = fn('one') + DOCS + long('big', 80) + fn('two');
  const shown = async (from: string, context: number) => {
    const { session } = await changed(t, old, old.replace(from, 'x()'));
    const { file } = await panelState(session, new Highlighter(), 'a.ts', context);
    const lines = file!.blocks[0]!.lines.map(({ spans }) => spans.map(([text]) => text).join(''));
    return [lines[0], lines.at(-1)];
  };
  assert.deepEqual(await shown('bigStep5()', 50), ['// Docs 0.', '  bigStep55();']);
  assert.deepEqual(await shown('bigStep70()', 50), ['  bigStep20();', '}']);
  assert.deepEqual(await shown('bigStep5()', 4), ['  bigStep1();', '  bigStep9();']);
  assert.deepEqual(await shown('bigStep0()', 0), ['  bigStep0();', '  x();']);
  assert.deepEqual(await shown('bigStep0()', 1), ['// Docs 0.', '  bigStep1();']);
});

const seen = async (t: TestContext, old: string, now: string, name = 'a.txt') => {
  const { session } = await changed(t, old, now, name);
  const [only] = blocks(session);
  session.saveComment(only!.id, 'why?');
  const { start, count } = changedPart(placeBlocks(blocks(session), now.split('\n'))[0]!);
  const place = placeOf(only!);
  const heading = session.preview().split('\n').find((line) => line.startsWith('## 1.'))!;
  assert.ok(heading.endsWith(`· whole block, ${place}`), `${heading} | ${place}`);
  return [place, start + 1, count];
};
const rows = (count: number) => Array.from({ length: count }, (_, index) => `row ${index + 1}\n`).join('');

test('the place of a block is that of its changes, in the list, the message and the editor', async (t) => {
  const old = rows(40);
  assert.deepEqual(await seen(t, old, old.replace('row 4\n', 'x\n')), ['line 4', 4, 1]);
  assert.deepEqual(await seen(t, old, old.replace('row 1\n', 'x\n')), ['line 1', 1, 1]);
  assert.deepEqual(await seen(t, old, old.replace('row 20\n', 'x\n').replace('row 23\n', 'y\n')), ['lines 20-23', 20, 4]);
  // In a function that is read as a whole too.
  assert.deepEqual(await seen(t, fn('one'), fn('one').replace('step3("one")', 'x()'), 'a.ts'), ['line 5', 5, 1]);
});

test('deleted code is after the line before it', async (t) => {
  const old = rows(40);
  assert.deepEqual(await seen(t, old, old.replace('row 4\nrow 5\n', '')), ['after line 3', 4, 0]);
  // With no line before it, only the old version can tell.
  assert.deepEqual(await seen(t, old, old.replace('row 1\nrow 2\n', '')), ['lines 1-2 of the old version', 1, 0]);
  // In the editor, the last line of the block stands for what was after it.
  assert.deepEqual(await seen(t, old, old.replace('row 40\n', '')), ['after line 39', 39, 0]);
});

test('changes with up to four unchanged lines between them are one block, everywhere', async (t) => {
  // With a parser, in a long function, and without one.
  const old = { 'a.ts': long('big', 80), 'a.txt': rows(80) };
  const project = new Project(t);
  const write = (numbers: readonly number[]) => {
    for (const [name, code] of Object.entries(old)) {
      project.write(name, code.split('\n').map((text, index) => (numbers.includes(index + 1) ? `${text} // x` : text)).join('\n'));
    }
  };
  write([]);
  project.commit('start');
  const session = await project.open();
  for (const [numbers, expected] of [
    [[20, 23, 26, 29], ['lines 20-29, 16 in all']],
    [[20, 25], ['lines 20-25, 12 in all']],
    [[20, 26], ['line 20, 6 in all', 'line 26, 7 in all']],
    [[20, 27, 33], ['line 20, 7 in all', 'line 27, 6 in all', 'line 33, 7 in all']],
  ] as const) {
    write(numbers);
    await session.refresh();
    for (const file of session.snapshot.files) {
      assert.deepEqual(file.blocks.map((item) => `${placeOf(item).replace(/ of an.*/, '')}, ${item.newCount} in all`), expected, file.path);
      const shown = file.blocks.flatMap(({ lines }) => lines.flatMap(({ newNo }) => newNo ?? []));
      assert.equal(new Set(shown).size, shown.length, 'each line is shown once');
    }
  }
  // Each one can be put back alone.
  while (blocks(session).length > 0) assert.equal(await session.revert(blocks(session)[0]!.id), 'reverted');
  for (const [name, code] of Object.entries(old)) assert.equal(project.read(name), code);
});

test('an Ok holds when the change next to it is put back, unless they shared their lines around', async (t) => {
  for (const [second, status] of [[26, 'needs_review'], [27, 'ok']] as const) {
    const old = rows(40);
    const { session } = await changed(t, old, old.replace('row 20\n', 'x\n').replace(`row ${second}\n`, 'y\n'), 'a.txt');
    const [first, next] = blocks(session);
    session.approve(first!.id);
    await session.revert(next!.id);
    assert.deepEqual(blocks(session).map((item) => session.status(item)), [status]);
  }
});
