import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { blocks, Project } from './project.ts';

const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

for (const [name, newline] of [['LF', '\n'], ['CRLF', '\r\n']] as const) {
  test(`the lines around a change are the real ones, as many as asked for (${name})`, async (t) => {
    const project = new Project(t);
    const old = numbered(1, 60);
    const now = [
      ...numbered(1, 4), 'inserted a', 'inserted b', ...numbered(5, 19), 'changed 20',
      ...numbered(21, 29), 'changed 30', ...numbered(31, 49), ...numbered(52, 60),
    ];
    // Without colors for .txt, and with them for .ts.
    for (const file of ['a.txt', 'a.ts']) project.write(file, old.join(newline) + newline);
    project.commit('start');
    for (const file of ['a.txt', 'a.ts']) project.write(file, now.join(newline) + newline);
    const session = await project.open();
    session.approve(blocks(session)[0]!.id);
    const ids = blocks(session).map((block) => `${block.id} ${session.status(block)}`);

    for (const file of ['a.txt', 'a.ts']) {
      for (const [count, expected] of [
        [0, ['0+0', '0+0', '0+0', '0+0']],
        [1, ['1+1', '1+1', '1+1', '1+1']],
        [3, ['3+3', '3+3', '3+3', '3+3']],
        // Up to the start of the file, and to the next block with its own three lines.
        [5, ['4+5', '5+5', '5+5', '5+5']],
        [50, ['4+12', '12+6', '6+16', '16+9']],
      ] as const) {
        const { file: view } = await panelState(session, new Highlighter(), file, count);
        const around = view!.blocks.map(({ lines }) => {
          for (const line of lines) {
            const text = line.spans.map(([part]) => part).join('');
            if (line.kind !== 'added') assert.equal(text, old[line.oldNo! - 1]);
            if (line.kind !== 'removed') assert.equal(text, now[line.newNo! - 1]);
          }
          const first = lines.findIndex((line) => line.kind !== 'context');
          return `${first}+${lines.length - 1 - lines.findLastIndex((line) => line.kind !== 'context')}`;
        });
        assert.deepEqual(around, expected, `${file}, ${count} lines`);
      }
    }
    assert.deepEqual(blocks(session).map((block) => `${block.id} ${session.status(block)}`), ids);
  });
}

test('new and deleted files are shown as they are', async (t) => {
  const project = new Project(t);
  project.write('gone.txt', 'a\nb\n');
  project.commit('start');
  project.git('rm', '-q', 'gone.txt');
  project.write('new.txt', 'other\nwords\n');
  const session = await project.open();
  for (const file of ['gone.txt', 'new.txt']) {
    for (const count of [0, 50]) {
      const { file: view } = await panelState(session, new Highlighter(), file, count);
      assert.equal(view!.blocks.flatMap((block) => block.lines).length, 2, `${file}, ${count}`);
    }
  }
});
