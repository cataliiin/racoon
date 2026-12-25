import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { Project } from './project.ts';

const filler = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}.\r\n\r\n`).join('');

test('blocks of Markdown files come formatted too, each with its own part of the document', async (t) => {
  const project = new Project(t);
  project.write('README.md', `# Title\r\n\r\nThe old way.\r\n\r\n${filler}- last\r\n`);
  project.write('gone.md', '# Gone\n');
  project.write('a.ts', '// # one\n');
  project.commit('start');
  project.edit('README.md', 'old way', 'new way');
  project.edit('README.md', '- last', '- last\r\n- more');
  rmSync(path.join(project.root, 'gone.md'));
  project.write('new.md', 'Hi\n');
  project.edit('a.ts', 'one', 'two');
  const session = await project.open();
  const highlighter = new Highlighter();
  const look = async (name: string, context?: number) =>
    (await panelState(session, highlighter, name, context)).file!.blocks.map(({ preview }) => preview && 'parts' in preview ? {
      hidden: preview.hidden,
      parts: preview.parts.map(({ change, cells }) => `${change}: ${cells.flat().map(({ text }) => text).join('')}`),
    } : null);

  const [first, second] = await look('README.md');
  assert.deepEqual(first, { hidden: 0, parts: ['same: Title', 'removed: The old way.', 'added: The new way.', 'same: Paragraph 0.'] });
  assert.deepEqual(second!.parts.slice(-2), ['same: last', 'added: more']);
  assert.deepEqual((await look('README.md', 1))[0]!.parts, ['removed: The old way.', 'added: The new way.'], 'follows the lines that are shown');
  assert.deepEqual(await look('gone.md'), [{ hidden: 0, parts: ['removed: Gone'] }]);
  assert.deepEqual(await look('new.md'), [{ hidden: 0, parts: ['added: Hi'] }]);
  assert.deepEqual(await look('a.ts'), [null]);
});
