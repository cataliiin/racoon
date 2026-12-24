import { copyFile, rm } from 'node:fs/promises';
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
  minify: !process.argv.includes('--e2e'),
  sourcemap: true,
});
await build({
  bundle: true,
  entryPoints: { webview: 'src/webview/main.ts', recap: 'src/webview/recap.ts', categories: 'src/webview/categories.ts' },
  outdir: 'dist',
  platform: 'browser',
  target: 'chrome128',
  minify: !process.argv.includes('--e2e'),
  format: 'iife',
  logLevel: 'info',
});
await copyFile('src/webview/style.css', 'dist/webview.css');

if (process.argv.includes('--e2e')) {
  await build({
    ...common,
    entryPoints: ['test/e2e/index.ts'],
    outfile: 'dist/e2e/index.js',
    sourcemap: 'inline',
  });
}
