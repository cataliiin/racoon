import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { effectiveKeys, type Keybinding, keyLabel, parseLooseJson } from '../../src/core/util/keybindings.ts';
import { SHORTCUTS } from '../../src/shared/shortcuts.ts';

const defaults = [
  { command: 'ok', key: 'alt+a', mac: 'ctrl+alt+a' },
  { command: 'undo', key: 'alt+shift+u' },
];

test('the keys the user chose replace the defaults', () => {
  const user = parseLooseJson(`// Place your key bindings in this file
[
  { "key": "ctrl+k g", "command": "ok" }, /* mine */
  { "key": "alt+a", "command": "-ok", "when": "a // b" },
  { "key": "shift+alt+u", "command": "-undo", },
]`);
  assert.deepEqual([...effectiveKeys(defaults, user, false)], [['ok', 'ctrl+k g']]);
  assert.deepEqual([...effectiveKeys(defaults, [], true)], [['ok', 'ctrl+alt+a'], ['undo', 'alt+shift+u']]);
  assert.deepEqual([...effectiveKeys(defaults, [{ key: 'alt+z', command: '-ok' }], false)][0], ['ok', 'alt+a']);
  assert.deepEqual([...effectiveKeys(defaults, 'broken', false)].length, 2);
  assert.deepEqual(parseLooseJson('\uFEFF// nothing yet\n'), []);
});

test('keys are written as in the menus', () => {
  assert.equal(keyLabel('shift+alt+k', false), 'Shift+Alt+K');
  assert.equal(keyLabel('ctrl+k ctrl+[KeyG]', false), 'Ctrl+K Ctrl+G');
  assert.equal(keyLabel('ctrl++', false), 'Ctrl++');
  assert.equal(keyLabel('ctrl+alt+shift+k', true), '⌃⇧⌥K');
  assert.equal(keyLabel('alt+enter', true), '⌥⏎');
});

test('every shortcut has one key, a command and can be turned off', () => {
  const { contributes } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')) as {
    contributes: { keybindings: (Keybinding & { when: string })[]; commands: { command: string }[] };
  };
  for (const command of Object.values(SHORTCUTS)) {
    assert.equal(contributes.keybindings.filter((item) => item.command === command).length, 1, command);
    assert.ok(contributes.commands.some((item) => item.command === command), command);
  }
  for (const { command, when, key, mac } of contributes.keybindings) {
    assert.ok(when.startsWith('config.racoon.shortcuts.enabled && '), command);
    // On macOS, Option with a letter types a character.
    if (/^alt\+(shift\+)?[a-z]$/.test(key)) assert.equal(mac, `ctrl+${key}`, command);
    else if (key.startsWith('ctrl+')) assert.equal(mac, key.replace('ctrl', 'cmd'), command);
    assert.match(keyLabel(mac ?? key, true), /^[⌃⇧⌥⌘]+[A-Z⏎]$/, command);
  }
});
