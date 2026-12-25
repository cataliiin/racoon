import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { Project } from './project.ts';

const cell = (source: string, type = 'code') => ({
  cell_type: type, ...(type === 'code' && { execution_count: 1, outputs: [] }), metadata: {}, source: source.split(/(?<=\n)/),
});
const book = (...cells: object[]) => `${JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 4 }, null, 1)}\n`;
const first = 'def total():\n    return 1\n\nprint(total())';

for (const eol of ['\n', '\r\n']) {
  test(`notebooks are read cell by cell, with ${JSON.stringify(eol)} at the end of lines`, async (t) => {
    const project = new Project(t);
    const save = (...cells: object[]) => project.write('a.ipynb', book(...cells).replaceAll('\n', eol));
    save(cell(first), cell('Some *text*', 'markdown'), cell('b = 2'));
    project.commit('start');
    const before = project.read('a.ipynb');
    save(cell(first.replace('return 1', 'return 2')), cell('New *text*', 'markdown'), cell('b = 2'));
    const session = await project.open();
    const view = async () => (await panelState(session, new Highlighter(), 'a.ipynb')).file!.blocks;

    const [code, text] = await view();
    assert.deepEqual([code!.title, code!.place, code!.added, code!.removed, code!.canPropose], ['Cell 1', 'Code · In [1]', 1, 1, false]);
    assert.deepEqual(code!.lines.map(({ kind, spans }) => `${kind}: ${spans.map(([part]) => part).join('')}`),
      ['context: def total():', 'removed:     return 1', 'added:     return 2', 'context: ', 'context: print(total())']);
    assert.ok(code!.lines[0]!.spans.some(([part, style]) => part === 'def' && style === 'keyword'));
    assert.equal(text!.place, 'Markdown');
    assert.ok(text!.preview && 'parts' in text!.preview);

    // The message quotes the code, not the file.
    session.saveDraft(code!.id, { comment: 'Why 2?' });
    assert.match(session.preview(), /`a\.ipynb` · Cell 1 /);
    assert.ok(session.preview().includes('```diff\n def total():\n-    return 1\n+    return 2\n \n print(total())\n```'));

    session.approve(text!.id);
    project.write('a.ipynb', project.read('a.ipynb').replace('return 2', 'return 3'));
    await session.refresh();
    assert.deepEqual((await view()).map(({ status, threads }) => [status, threads.length]), [['draft', 1], ['ok', 0]]);

    for (const { id } of await view()) assert.equal(await session.revert(id).then((result) => typeof result), 'string');
    assert.equal(project.read('a.ipynb'), before);
  });
}
