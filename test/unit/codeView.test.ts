import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CODE_VIEWS, nextView, oneSide, sideBySide } from '../../src/shared/codeView.ts';
import type { LineView } from '../../src/shared/protocol.ts';

/** ' a' is unchanged, '-a' deleted and '+a' added. */
function lines(...source: string[]): LineView[] {
  return source.map((line) => ({
    kind: line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'context',
    oldNo: null, newNo: null, spans: [[line.slice(1), '', false]],
  }));
}
const text = (line: LineView | null) => line && line.spans.map(([part]) => part).join('');

test('one side leaves a mark where the other one has lines of its own', () => {
  const change = lines(' a', '-b', '-c', '+B', ' d', '-e', '-f', ' g', '+h');
  assert.deepEqual(oneSide(change, 'new').map(text), ['a', 'B', 'd', '2 lines deleted here', 'g', 'h']);
  assert.deepEqual(oneSide(change, 'old').map(text), ['a', 'b', 'c', 'd', 'e', 'f', 'g', '1 line added here']);
});

test('side by side, both versions stay aligned and whole', () => {
  const change = lines(' a', '-b', '-c', '+B', ' d', '+e');
  const rows = sideBySide(change);
  assert.deepEqual(rows.map((row) => [text(row.old), text(row.new)]), [['a', 'a'], ['b', 'B'], ['c', null], ['d', 'd'], [null, 'e']]);
  assert.deepEqual(rows.flatMap((row) => row.old ?? []).map(text), change.filter(({ kind }) => kind !== 'added').map(text));
  assert.deepEqual(rows.flatMap((row) => row.new ?? []).map(text), change.filter(({ kind }) => kind !== 'removed').map(text));
});

test('the setting offers the same views as the panel, and the shortcut goes through all', () => {
  const { contributes } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'));
  const setting = contributes.configuration.properties['racoon.codeView'];
  assert.deepEqual(setting.enum, [...CODE_VIEWS]);
  assert.equal(setting.default, CODE_VIEWS[0]);
  assert.deepEqual(CODE_VIEWS.map(nextView), ['sideBySide', 'new', 'old', 'changes']);
});
