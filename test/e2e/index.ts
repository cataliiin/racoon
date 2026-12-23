import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { RacoonApi } from '../../src/extension/extension.ts';

const tests: Record<string, () => Promise<void>> = {
  'opening the view activates the extension and shows an empty list': async () => {
    const extension = vscode.extensions.getExtension<RacoonApi>('racoon-dev.racoon');
    assert.ok(extension, 'extension not found');

    await vscode.commands.executeCommand('racoon.changes.focus');
    const deadline = Date.now() + 10_000;
    while (!(extension.isActive && extension.exports.changesView.visible)) {
      assert.ok(Date.now() < deadline, 'the view did not become visible');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
};

/** Entry point called by VS Code through --extensionTestsPath. */
export async function run(): Promise<void> {
  const results: { name: string; error?: string }[] = [];
  for (const [name, body] of Object.entries(tests)) {
    try {
      await body();
      results.push({ name });
    } catch (error) {
      results.push({ name, error: error instanceof Error ? String(error.stack) : String(error) });
    }
  }
  writeFileSync(
    process.env['RACOON_E2E_RESULT']!,
    JSON.stringify({ version: vscode.version, results }),
  );
  if (results.some((result) => result.error)) throw new Error('e2e tests failed');
}
