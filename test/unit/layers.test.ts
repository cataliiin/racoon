import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const src = path.resolve(import.meta.dirname, '../../src');

/** What each layer must not import. The UI has to stay replaceable. */
const forbidden: Record<string, RegExp> = {
  core: /^vscode$|^(node:)?(fs|child_process)(\/|$)|\/(git|session|extension)\//,
  git: /^vscode$|\/(session|extension)\//,
  session: /^vscode$|\/extension\//,
};

function importsOf(source: string): string[] {
  const pattern = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]([^'"]+)['"]/g;
  return [...source.matchAll(pattern)].map((match) => match[1]!);
}

function violations(layer: string, source: string): string[] {
  return importsOf(source).filter((specifier) => forbidden[layer]!.test(specifier));
}

for (const layer of Object.keys(forbidden)) {
  test(`${layer} respects the layer boundaries`, () => {
    const directory = path.join(src, layer);
    // Layers are created stage by stage.
    if (!existsSync(directory)) return;
    for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const source = readFileSync(path.join(directory, file), 'utf8');
      assert.deepEqual(violations(layer, source), [], `${layer}/${file}`);
    }
  });
}

test('the boundary check detects forbidden imports', () => {
  assert.deepEqual(violations('core', "import * as vscode from 'vscode';"), ['vscode']);
  assert.deepEqual(violations('core', "import { readFile } from 'node:fs/promises';"), [
    'node:fs/promises',
  ]);
  assert.deepEqual(violations('git', "const x = await import('../session/session.ts');"), [
    '../session/session.ts',
  ]);
  assert.deepEqual(violations('session', "import { diff } from '../core/diff.ts';"), []);
});
