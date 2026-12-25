import assert from 'node:assert/strict';
import { test } from 'node:test';
import { similarity } from '../../src/core/review/tracking.ts';

test('similarity ignores indentation', () => {
  assert.equal(similarity(['  a', 'b'], ['a', '    b', '']), 1);
  assert.equal(similarity(['a'], []), 0);
});
