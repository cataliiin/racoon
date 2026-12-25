import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { mediaOf } from '../../src/session/view/media.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { Project } from './project.ts';

const bytes = (...rest: number[]) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, ...rest]);
const url = (content: Buffer) => `data:image/png;base64,${content.toString('base64')}`;

test('an image is one thing: one card, one comment, both versions to look at', async (t) => {
  const project = new Project(t);
  project.write('img/changed.png', bytes(1));
  project.write('img/gone.png', bytes(2));
  project.write('data.bin', bytes(3));
  project.write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  project.write('a.ts', 'one\n');
  project.commit('start');
  project.write('img/changed.png', bytes(4, 5));
  rmSync(path.join(project.root, 'img/gone.png'));
  project.write('img/new.png', bytes(6));
  project.write('data.bin', bytes(7));
  project.write('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="9"/>\n');
  project.write('a.ts', 'two\n');
  const session = await project.open();
  const view = async (name: string) => (await panelState(session, new Highlighter(), name)).file!;

  const changed = await view('img/changed.png');
  assert.equal(changed.whole, true);
  assert.equal(changed.canComment, false, 'the comment on the block is the only one');
  assert.deepEqual([changed.blocks.length, changed.blocks[0]!.title, changed.blocks[0]!.note], [1, 'Image', null]);
  assert.deepEqual(await mediaOf(session, 'img/changed.png'), {
    old: { bytes: 6, url: url(bytes(1)) }, new: { bytes: 7, url: url(bytes(4, 5)) },
  });
  assert.deepEqual(await mediaOf(session, 'img/new.png'), { old: null, new: { bytes: 6, url: url(bytes(6)) } });
  assert.deepEqual(await mediaOf(session, 'img/gone.png'), { old: { bytes: 6, url: url(bytes(2)) }, new: null });

  // Other binary files have the one card too, without a preview.
  const binary = await view('data.bin');
  assert.deepEqual([binary.whole, binary.media, binary.canComment, binary.blocks[0]!.note], [true, null, false, 'Binary file changed']);

  // The code of an SVG is reviewed as code, below its preview.
  const svg = await view('icon.svg');
  assert.equal(svg.whole, false);
  assert.equal(svg.canComment, true);
  assert.deepEqual([svg.media?.old, svg.media?.new], [true, true]);

  assert.equal((await view('a.ts')).media, null);
  assert.deepEqual(await mediaOf(session, 'a.ts'), { old: null, new: null }, 'only images are handed out');
  assert.deepEqual(await mediaOf(session, '../state/review.json'), { old: null, new: null });
});
