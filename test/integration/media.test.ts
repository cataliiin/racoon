import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { mediaOf } from '../../src/session/view/media.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import { Project } from './project.ts';

test('sound and video have one card, with both versions to play', async (t) => {
  const project = new Project(t);
  project.write('beep.wav', Buffer.from('RIFF\0\x01'));
  project.write('words.mp3', 'only text\n');
  project.commit('start');
  project.write('beep.wav', Buffer.from('RIFF\0\x02'));
  project.write('words.mp3', 'other text\n');
  project.write('clip.mp4', Buffer.from('\0\0stsd\0\0\0\x01\0\0\0\0\0\0\0\0mp4a', 'latin1'));
  project.write('bad.ttf', Buffer.from([0, 1, 2]));
  project.write('bad.zip', Buffer.from([0, 1, 2]));
  project.write('none.zip', Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]));
  const session = await project.open();
  const view = async (name: string) => (await panelState(session, new Highlighter(), name)).file!;

  const sound = await view('beep.wav');
  assert.deepEqual([sound.whole, sound.canComment, sound.media?.kind, sound.blocks[0]!.title, sound.blocks[0]!.note], [true, false, 'audio', 'Audio', null]);
  const url = (byte: string) => `data:audio/wav;base64,${Buffer.from(`RIFF\0${byte}`).toString('base64')}`;
  assert.deepEqual(await mediaOf(session, 'beep.wav'), { old: { bytes: 6, url: url('\x01') }, new: { bytes: 6, url: url('\x02') } });

  assert.equal((await view('clip.mp4')).blocks[0]!.title, 'Video');
  const { old, new: clip } = await mediaOf(session, 'clip.mp4');
  assert.deepEqual([old, clip?.aac], [null, true]);

  assert.equal((await view('bad.ttf')).blocks[0]!.title, 'Font');
  assert.deepEqual((await mediaOf(session, 'bad.ttf')).new, { bytes: 3, url: 'data:font/ttf;base64,AAEC', font: null });

  assert.equal((await view('bad.zip')).blocks[0]!.title, 'Archive');
  assert.deepEqual((await mediaOf(session, 'bad.zip')).new, { bytes: 3, url: null, files: null });
  assert.deepEqual((await mediaOf(session, 'none.zip')).new, { bytes: 22, url: null, files: [] });

  // Whatever its name says, a file with lines is read as lines.
  assert.deepEqual([(await view('words.mp3')).media, (await view('words.mp3')).whole], [null, false]);
});
