import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { allBlocks, currentCode } from '../../src/core/types.ts';
import type { ReviewSession } from '../../src/session/session.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { amountOf, fileChangeOf } from '../../src/session/view/words.ts';
import { fn, Project } from './project.ts';

/** A function with the same name and other code. */
const other = (name: string) => `function ${name}() {\n${Array.from({ length: 9 }, (_, i) => `  const ${name}${i} = work(${i});`).join('\n')}\n  return ${name}0;\n}\n\n`;
const NAMES = ['one', 'two', 'three', 'four', 'five', 'six'];
const OLD = NAMES.map((name) => fn(name)).join('');

async function edited(t: TestContext, now: string, old = OLD): Promise<{ project: Project; session: ReviewSession }> {
  const project = new Project(t);
  project.write('a.ts', old);
  project.commit('start');
  project.write('a.ts', now);
  return { project, session: await project.open() };
}
const fileOf = (session: ReviewSession) => session.findFile('a.ts')!;
const labels = (session: ReviewSession) => fileOf(session).blocks.map(({ label, change }) => `${label} ${change}`);

/** `two` stays, `five` is gone and `extra` is new. */
const REWRITTEN = ['one', 'two', 'three', 'extra', 'four', 'six'].map((name) => (name === 'two' ? fn(name) : other(name))).join('');

test('a file edited over 75% is one piece, with each function next to its old version', async (t) => {
  const { session } = await edited(t, REWRITTEN);
  const file = fileOf(session);
  assert.equal(file.rewritten, true);
  assert.deepEqual(labels(session), ['one() modified', 'three() modified', 'extra() added', 'four() modified', 'five() removed', 'six() modified']);
  assert.deepEqual(session.progress(), { done: 0, total: 1 });
  assert.equal(amountOf(session, allBlocks(session.snapshot)), '1 file');
  assert.equal(fileChangeOf(file), 'rewritten file');
  const { file: view } = await panelState(session, new Highlighter(), 'a.ts');
  assert.deepEqual([view?.onePiece, view?.note, view?.blocks[0]?.revert], ['rewritten', 'rewritten file', 'Revert file']);
});

test('the sections of a rewritten file hold every change, at the right lines', async (t) => {
  for (const [old, now] of [
    [OLD, REWRITTEN], [OLD, REWRITTEN.trimEnd()], [OLD.replaceAll('\n', '\r\n'), REWRITTEN.replaceAll('\n', '\r\n')],
    // The same function twice in one place.
    [OLD, `${other('one')}${other('copy')}${other('copy')}${other('six')}`],
  ] as const) {
    const { session } = await edited(t, now, old);
    const { blocks, rewritten } = fileOf(session);
    assert.equal(rewritten, true);
    assert.equal(new Set(blocks.map(({ id }) => id)).size, blocks.length);
    const [before, after] = [old.split('\n'), now.split('\n')];
    const [gone, fresh] = [new Set<number>(), new Set<number>()];
    for (const block of blocks) {
      assert.deepEqual(currentCode(block), after.slice(block.newStart - (block.newCount ? 1 : 0)).slice(0, block.newCount));
      for (const line of block.lines) {
        if (line.kind !== 'added') assert.equal(line.text, before[line.oldNo! - 1]);
        if (line.kind === 'removed') gone.add(line.oldNo!);
        if (line.kind === 'added') fresh.add(line.newNo!);
      }
    }
    // What the sections do not mention is the same in both versions.
    const rest = (lines: readonly string[], skipped: ReadonlySet<number>) => lines.filter((_, index) => !skipped.has(index + 1)).join('\n').trimEnd();
    assert.equal(rest(before, gone), rest(after, fresh));
  }
});

test('other edits stay blocks', async (t) => {
  // Half of it.
  assert.equal(fileOf((await edited(t, ['one', 'two', 'three'].map(other).join('') + ['four', 'five', 'six'].map((name) => fn(name)).join(''))).session).rewritten, undefined);
  // Much new code after the old one.
  assert.equal(fileOf((await edited(t, OLD + Array.from({ length: 40 }, (_, i) => other(`n${i}`)).join(''))).session).rewritten, undefined);
  // One short piece of text is a block anyway.
  assert.equal(fileOf((await edited(t, '2.0\n', '1.0\n')).session).rewritten, undefined);
});

test('one Ok covers a rewritten file, and only what changes comes back', async (t) => {
  const { project, session } = await edited(t, REWRITTEN);
  session.saveComment(fileOf(session).blocks[1]!.id, 'why?');
  session.approveAll(session.toApprove(fileOf(session).blocks[0]!));
  assert.deepEqual(fileOf(session).blocks.map((block) => session.status(block)), ['ok', 'draft', 'ok', 'ok', 'ok', 'ok']);
  project.edit('a.ts', 'work(3)', 'agent(3)');
  await session.refresh();
  assert.deepEqual(fileOf(session).blocks.map((block) => session.status(block)), ['needs_review', 'draft', 'ok', 'ok', 'ok', 'ok']);
});

test('a rewritten file gets its old code back as a whole, and the change can return', async (t) => {
  for (const eol of ['\n', '\r\n']) {
    const [old, now] = [OLD.replaceAll('\n', eol), REWRITTEN.trimEnd().replaceAll('\n', eol)];
    const { project, session } = await edited(t, now, old);
    session.saveComment(fileOf(session).blocks[2]!.id, 'why?');
    assert.equal(await session.deleteNewFile('a.ts'), 'changed', 'never deleted');
    assert.equal(await session.revertFile('a.ts'), 'reverted');
    assert.equal(project.read('a.ts'), old);
    assert.equal(session.findFile('a.ts'), undefined);
    const [item] = session.reverted('a.ts');
    assert.equal(await session.undoRevert(item!.id), 'restored');
    assert.equal(project.read('a.ts'), now);
    assert.equal(session.blockOf(session.drafts[0]!)?.label, 'extra()');
  }
});
