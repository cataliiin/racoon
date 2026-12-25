import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathKey } from '../../src/core/util/pathKey.ts';

test('one file has one key, however its path is written', () => {
  // The same name, with its accents as separate characters.
  const apart = 'src/Notițe.ts'.normalize('NFD');
  assert.notEqual(apart, 'src/Notițe.ts');
  for (const platform of ['darwin', 'win32']) {
    assert.equal(pathKey(apart, platform), pathKey('SRC/notițe.ts', platform));
  }
  assert.equal(pathKey(apart, 'linux'), 'src/Notițe.ts');
  assert.notEqual(pathKey('a.ts', 'linux'), pathKey('A.ts', 'linux'));
});
