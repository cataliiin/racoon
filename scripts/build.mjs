import { rm } from 'node:fs/promises';
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  // Matches the Node version shipped with the oldest supported VS Code.
  target: 'node20',
  format: 'cjs',
  external: ['vscode'],
  logLevel: 'info',
};

await rm('dist', { recursive: true, force: true });
await build({
  ...common,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  sourcemap: true,
});

if (process.argv.includes('--e2e')) {
  await build({
    ...common,
    entryPoints: ['test/e2e/index.ts'],
    outfile: 'dist/e2e/index.js',
    sourcemap: 'inline',
  });
}
