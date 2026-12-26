import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { functionPieces, type Piece } from '../../src/core/blocks/functionBlocks.ts';
import { partLines, type RawFile } from '../../src/core/diff/parseDiff.ts';
import type { Block } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { block, blocks, fn, Project } from './project.ts';

// A block is about one function, also where Git shows the changes of several as one.

async function changed(t: TestContext, old: string, now: string, name = 'a.ts'): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write(name, old);
  project.commit('start');
  project.write(name, now);
  return { project, session: await project.open() };
}
const shape = (session: ReviewSession) => blocks(session).map(({ label, newCount, isFunction }) => `${label} ${newCount}${isFunction ? ' whole' : ''}`);
const SIGN = { context: ' ', added: '+', removed: '-' };
const read = (session: ReviewSession) => blocks(session).map(({ lines }) => lines.map(({ kind, text }) => `${SIGN[kind]}${text}`));
const steps = (name: string, count: number) => Array.from({ length: count }, (_, index) => `  ${name}${index}();\n`).join('');

/** Puts some blocks back, or in, one by one: together they turn one version into the other. */
function check(old: string, now: string, pieces: readonly (Block | Piece)[], name: string): void {
  const [back, forth] = [now.split('\n'), old.split('\n')];
  let [oldEnd, newEnd] = [Infinity, Infinity];
  // From the last one up, so that the places of the others stay right.
  for (const piece of pieces.toReversed()) {
    const { oldStart, oldCount, newStart, newCount } = piece;
    const lines = piece.lines.map((line) => ({ kind: line.kind, text: 'raw' in line ? line.raw : line.text }));
    const [before, after] = (['added', 'removed'] as const).map((other) => lines.filter(({ kind }) => kind !== other).map(({ text }) => text)) as [string[], string[]];
    const [from, to] = [oldCount > 0 ? oldStart - 1 : oldStart, newCount > 0 ? newStart - 1 : newStart];
    assert.deepEqual([before.length, after.length], [oldCount, newCount], name);
    assert.ok(from + oldCount <= oldEnd && to + newCount <= newEnd, `${name}: none has a line of another`);
    assert.deepEqual(back.splice(to, newCount, ...before), after, name);
    assert.deepEqual(forth.splice(from, oldCount, ...after), before, name);
    [oldEnd, newEnd] = [from, to];
  }
  assert.equal(back.join('\n'), old, name);
  assert.equal(forth.join('\n'), now, name);
}

test('new functions above one whose first line changed are apart from it, whatever their length together', async (t) => {
  const entry = (signature: string) => `function entry(${signature}) {\n${steps('entry', 47)}}\n`;
  const added = `/** Near. */\nfunction near() {\n${steps('near', 3)}}\n\n/** Lines. */\nfunction linesText() {\n${steps('lines', 16)}}\n\n`;
  const { session } = await changed(t, `${fn('one')}${entry('a, b')}`, `${fn('one')}${added}${entry('a, lines, b')}`);
  assert.deepEqual(shape(session), ['near() 7 whole', 'linesText() 20 whole', 'entry() 49 whole']);
  assert.deepEqual(read(session)[2]!.slice(0, 3), ['-function entry(a, b) {', '+function entry(a, lines, b) {', '   entry0();'], 'the old line is next to the new one');
});

test('a function and the new one below it do not share the brace that Git kept', async (t) => {
  const old = fn('one') + fn('last');
  const one = fn('one', 'changed');
  const { project, session } = await changed(t, old, one + fn('two') + fn('last'));
  assert.deepEqual(shape(session), ['one() 11 whole', 'two() 12 whole']);
  assert.deepEqual(read(session)[0]!.filter((line) => !line.startsWith(' ')), ['-  return "original";', '+  return "changed";']);
  assert.ok(read(session)[1]!.every((line) => line.startsWith('+')));

  // Each can be put back alone.
  assert.equal(await session.revert(block(session, 'two()').id), 'reverted');
  assert.equal(project.read('a.ts'), one + fn('last'));
  assert.equal(await session.undoRevert(session.reverted()[0]!.id), 'restored');
  assert.equal(await session.revert(block(session, 'one()').id), 'reverted');
  assert.equal(project.read('a.ts'), old.replace(fn('last'), fn('two') + fn('last')));
  assert.equal(await session.revert(block(session, 'two()').id), 'reverted');
  assert.equal(project.read('a.ts'), old);
});

test('functions deleted one after the other are a block each', async (t) => {
  const old = fn('one') + fn('two') + fn('three') + fn('four');
  const { project, session } = await changed(t, old, fn('one') + fn('four'));
  assert.deepEqual(blocks(session).map(({ label, newCount, oldCount }) => [label, newCount, oldCount]), [['two()', 0, 12], ['three()', 0, 12]]);
  assert.equal(await session.revert(block(session, 'three()').id), 'reverted');
  assert.equal(project.read('a.ts'), fn('one') + fn('three') + fn('four'));
  assert.equal(await session.revert(block(session, 'two()').id), 'reverted');
  assert.equal(project.read('a.ts'), old);
});

test('code that only moved to a new function is not shown as changed', async (t) => {
  const body = steps('work', 20);
  const { session } = await changed(t, `function run() {\n${body}}\n`, `function run() {\n  prepare();\n  inside();\n}\n\nfunction inside() {\n${body}}\n`);
  assert.deepEqual(shape(session), ['run(), inside() 27 whole']);
  assert.equal(read(session)[0]!.filter((line) => line.startsWith('-')).length, 0);
});

test('a renamed function stays with those that took its place', async (t) => {
  const old = fn('zero') + fn('one') + fn('last');
  const { session } = await changed(t, old, fn('zero') + fn('first', 'x') + fn('second', 'y') + fn('last'));
  assert.equal(blocks(session).length, 1);
  assert.match(blocks(session)[0]!.label!, /first\(\), second\(\)/);
});

test('code between two functions stays where it was when one comes or goes in the middle of it', async (t) => {
  const old = `${fn('one')}const A = 1;\nconst B = 2;\n\n${fn('last')}`;
  const now = `${fn('one')}const A = 1;\n\n${fn('two')}const B = 2;\n\n${fn('last')}`;
  const { session } = await changed(t, old, now);
  assert.equal(blocks(session).length, 1);
  assert.ok(read(session)[0]!.every((line) => !line.startsWith('-')), read(session)[0]!.join('\n'));
  const back = await changed(t, now, old);
  assert.equal(blocks(back.session).length, 1);
  assert.ok(read(back.session)[0]!.every((line) => !line.startsWith('+')));
});

test('in every language with a parser, a changed function and the new one below it are apart', async (t) => {
  const project = new Project(t);
  /** The first function with its end changed, and maybe one more below. */
  const languages: Record<string, { code: (end: string, more: boolean) => string; labels: [string, string] }> = {
    'a.js': { code: (end, more) => `function one() {\n  a();\n  b();\n  ${end}();\n}\n${more ? '\nfunction two() {\n  c();\n  d();\n  e();\n}\n' : ''}`, labels: ['one()', 'two()'] },
    'a.tsx': { code: (end, more) => `const One = () => {\n  a();\n  b();\n  return <${end} />;\n};\n${more ? '\nconst Two = () => {\n  c();\n  d();\n  return <e />;\n};\n' : ''}`, labels: ['One()', 'Two()'] },
    'a.py': { code: (end, more) => `class Cart:\n    def one(self):\n        a()\n        b()\n        return ${end}\n${more ? '\n    def two(self):\n        c()\n        d()\n        return e\n' : ''}`, labels: ['Cart.one()', 'Cart.two()'] },
    'a.go': { code: (end, more) => `package a\n\nfunc One() int {\n\ta()\n\tb()\n\treturn ${end}\n}\n${more ? '\nfunc Two() int {\n\tc()\n\td()\n\treturn e\n}\n' : ''}`, labels: ['One()', 'Two()'] },
    'A.java': { code: (end, more) => `class A {\n  int one() {\n    a();\n    b();\n    return ${end};\n  }\n${more ? '\n  int two() {\n    c();\n    d();\n    return e;\n  }\n' : ''}}\n`, labels: ['A.one()', 'A.two()'] },
    'A.cs': { code: (end, more) => `class A\n{\n    int One()\n    {\n        a();\n        return ${end};\n    }\n${more ? '\n    int Two()\n    {\n        c();\n        return e;\n    }\n' : ''}}\n`, labels: ['A.One()', 'A.Two()'] },
    'a.rs': { code: (end, more) => `fn one() -> i32 {\n    a();\n    b();\n    ${end}\n}\n${more ? '\nfn two() -> i32 {\n    c();\n    d();\n    e\n}\n' : ''}`, labels: ['one()', 'two()'] },
    'a.php': { code: (end, more) => `<?php\nfunction one() {\n    a();\n    b();\n    return ${end};\n}\n${more ? '\nfunction two() {\n    c();\n    d();\n    return e;\n}\n' : ''}`, labels: ['one()', 'two()'] },
    'a.rb': { code: (end, more) => `class Cart\n  def one\n    a\n    b\n    ${end}\n  end\n${more ? '\n  def two\n    c\n    d\n    e\n  end\n' : ''}end\n`, labels: ['Cart.one()', 'Cart.two()'] },
  };
  for (const [name, { code }] of Object.entries(languages)) project.write(name, code('old', false));
  project.commit('start');
  for (const [name, { code }] of Object.entries(languages)) project.write(name, code('fresh', true));
  const session = await project.open();
  for (const [name, { code, labels }] of Object.entries(languages)) {
    const found = session.findFile(name)!.blocks;
    assert.deepEqual(found.map(({ label, isFunction }) => [label, isFunction]), labels.map((label) => [label, true]), name);
    check(code('old', false), code('fresh', true), found, name);
    // Without the new function the file is as if it had never been written.
    check(code('fresh', false), code('fresh', true), found.slice(1), name);
  }
});

test('whatever changes, the blocks have every line once and give back both versions', async (t) => {
  await new Project(t).open();
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const item = (index: number): string => {
    const lines = steps(`s${index % 5}`, 2 + random(6));
    return [
      `function f${index}() {\n${lines}}\n\n`, `/** Docs. */\nfunction f${index}(a) {\n${lines}  return '({';\n}\n\n`,
      `const C${index} = ${random(9)};\n`, `class K${index} {\n  one() {\n  ${lines}  }\n\n  two() {\n    x();\n  ${lines}  }\n}\n\n`, '}\n',
    ][[0, 0, 0, 1, 1, 2, 2, 3, 3, 4][random(random(12) === 0 ? 10 : 9)]!]!;
  };
  const linesOf = (text: string) => text.split('\n').slice(0, -1).map((raw) => ({ raw, noNewline: false }));
  let several = 0;
  for (let round = 0; round < 400; round++) {
    const parts = Array.from({ length: 3 + random(6) }, (_, index) => item(index));
    const old = parts.join('');
    const now = parts.flatMap((part, index) => [
      () => [part], () => [part], () => [], () => [part.replace('1();', 'x();')], () => [item(20 + index), part],
      () => [part.replace(/f(\d)\(/, 'g$1(')], () => [part.replace('2();\n', 'y();\n}\n\nfunction cut() {\n  z();\n')], () => [item(index)],
    ][random(8)]!()).join('');
    if (old === now) continue;
    const [was, is] = [linesOf(old), linesOf(now)];
    const hunk = { oldStart: 1, oldCount: was.length, newStart: 1, newCount: is.length, lines: partLines(was, is) };
    const raw: RawFile = {
      oldPath: 'a.ts', newPath: 'a.ts', added: false, deleted: false, renamed: false, binary: false,
      oldMode: '', newMode: '', oldBlob: 'a', newBlob: 'b', hunks: [hunk],
    };
    const pieces = functionPieces('a.ts', raw, old);
    if (!pieces) continue;
    if (pieces.length > 1) several++;
    check(old, now, pieces, `round ${round}`);
  }
  assert.ok(several > 200, `${several}`);
});
