import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareImages, imageType, sizeText } from '../../src/core/formats/images.ts';

const image = (...pixels: number[][]) => new Uint8ClampedArray(pixels.flat());
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

test('images are known by the end of their name', () => {
  assert.equal(imageType('docs/Logo.PNG'), 'image/png');
  assert.equal(imageType('a/icon.svg'), 'image/svg+xml');
  assert.equal(imageType('png'), null);
  assert.equal(imageType('icons.png/readme'), null);
  assert.equal(imageType('a.constructor'), null);
});

test('changed pixels are found and gathered in cells', () => {
  const before = image(RED, RED, RED, RED, RED, RED);
  const after = image(RED, RED, BLUE, RED, RED, RED);
  assert.deepEqual([...compareImages(before, after, 3, 2).cells], [0, 0, 1, 0, 0, 0]);
  const wide = compareImages(before, after, 3, 2, 2);
  assert.deepEqual([wide.columns, wide.rows, ...wide.cells], [2, 1, 0, 1]);
  assert.equal(wide.share, 1 / 6);
});

test('what nobody can see is not a change', () => {
  assert.equal(compareImages(image([200, 10, 10, 255]), image([205, 12, 8, 255]), 1, 1).share, 0);
  assert.equal(compareImages(image([255, 0, 0, 0]), image([0, 0, 255, 0]), 1, 1).share, 0);
  assert.equal(compareImages(image([255, 0, 0, 0]), image(RED), 1, 1).share, 1);
});

test('sizes are short', () => {
  assert.deepEqual([12, 2048, 250_000, 3_500_000].map(sizeText), ['12 B', '2.0 KB', '244 KB', '3.3 MB']);
});
