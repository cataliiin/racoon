import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');

test('the interface is in English only', () => {
  const sources = readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:ts|css)$/.test(file))
    .map((file) => path.join('src', file));
  for (const file of [...sources, 'package.json']) {
    const found = /.*[ăâîșțĂÂÎȘȚ„].*/u.exec(readFileSync(path.join(root, file), 'utf8'));
    assert.equal(found?.[0], undefined, file);
  }
});
