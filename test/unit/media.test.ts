import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasAacSound, lengthText, mediaType } from '../../src/core/formats/media.ts';

test('sound, video and images are known by the end of their name', () => {
  assert.deepEqual(['a/B.MP3', 'x.webm', 'x.png', 'x.woff2', 'x.VSIX', 'x.ts', 'mp3', 'x.constructor'].map((name) => mediaType(name)?.kind ?? null),
    ['audio', 'video', 'image', 'font', 'archive', null, null, null]);
});

test('lengths are short', () => {
  assert.deepEqual([0.42, 9.94, 9.96, 75, 3725].map(lengthText), ['0.4 s', '9.9 s', '0:10', '1:15', '1:02:05']);
});

test('AAC sound is found in the description of the tracks only', () => {
  const track = (codec: string) => Buffer.from(`....stsd\0\0\0\0\0\0\0\x01\0\0\0\x20${codec}....`, 'latin1');
  assert.equal(hasAacSound(Buffer.concat([track('avc1'), track('mp4a')])), true);
  assert.equal(hasAacSound(Buffer.concat([track('avc1'), Buffer.from('mp4a')])), false);
  assert.equal(hasAacSound(Buffer.from('stsd')), false);
});
