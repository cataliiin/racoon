import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ago, dayOf } from '../../src/core/util/time.ts';

const now = new Date(2026, 11, 24, 0, 30);

test('commit ages read naturally', () => {
  const texts = [10, 60, 3 * 3600, 2 * 86_400, 15 * 86_400, 400 * 86_400, -50].map((seconds) => ago(new Date(now.getTime() - seconds * 1000), now));
  assert.deepEqual(texts, ['just now', '1 minute ago', '3 hours ago', '2 days ago', '2 weeks ago', '1 year ago', 'just now']);
});

test('commits are grouped by calendar day, not by hours', () => {
  assert.equal(dayOf(new Date(2026, 11, 24, 0, 1), now), 'Today');
  assert.equal(dayOf(new Date(2026, 11, 23, 23, 59), now), 'Yesterday');
  assert.equal(dayOf(new Date(2026, 11, 20, 12), now), 'Sunday, December 20');
  assert.equal(dayOf(new Date(2026, 9, 2), now), 'October 2026');
});
