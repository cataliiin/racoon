import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { fn, Project } from './project.ts';

test('the old code of a block comes whole, whatever is shown of it', async (t) => {
  const project = new Project(t);
  project.write('a.ts', fn('one').replaceAll('\n', '\r\n'));
  project.write('b.ts', fn('two'));
  project.commit('start');
  project.edit('a.ts', 'step3("one")', 'other("one")');
  project.edit('b.ts', '  step3("two");\n', '  step3("two");\n  more();\n');
  project.write('c.ts', fn('three'));
  const session = await project.open();
  const blockOf = async (name: string, context: number) => (await panelState(session, new Highlighter(), name, context)).file!.blocks[0]!;
  for (const context of [0, 3, 10]) {
    const { code, oldCode } = await blockOf('a.ts', context);
    assert.equal(oldCode, code.replace('other("one")', 'step3("one")'));
  }
  const added = await blockOf('b.ts', 3);
  assert.equal(added.change, 'new code');
  assert.equal(added.oldCode, added.code.replace('  more();\n', ''), 'what was there without the added lines');
  assert.equal((await blockOf('c.ts', 3)).oldCode, null, 'a new file has no old code');

  // Written as it was, it is the same as taking the change back.
  const { id, oldCode } = await blockOf('a.ts', 3);
  session.saveCode(id, oldCode!);
  await session.apply(session.drafts[0]!.id);
  assert.equal(project.read('a.ts'), fn('one').replaceAll('\n', '\r\n'));
});
