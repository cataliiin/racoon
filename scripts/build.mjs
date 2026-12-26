import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { LANGUAGES } from '../src/core/code/syntax.ts';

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
const extension = await build({
  ...common,
  metafile: true,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  minify: !process.argv.includes('--e2e'),
  sourcemap: true,
});
const pages = await build({
  bundle: true,
  metafile: true,
  entryPoints: { webview: 'src/webview/panel/main.ts', recap: 'src/webview/recap.ts', categories: 'src/webview/categories.ts', raccoon: 'src/webview/raccoon.ts' },
  outdir: 'dist',
  platform: 'browser',
  target: 'chrome128',
  minify: !process.argv.includes('--e2e'),
  format: 'iife',
  logLevel: 'info',
});
await copyFile('src/webview/style.css', 'dist/webview.css');
await mkdir('dist/parsers');
for (const parser of ['tree-sitter', ...Object.keys(LANGUAGES).map((language) => `tree-sitter-${language}`)]) {
  await copyFile(`node_modules/@vscode/tree-sitter-wasm/wasm/${parser}.wasm`, `dist/parsers/${parser}.wasm`);
}
await writeFile('dist/licenses.txt', await licensesOf([extension.metafile, pages.metafile]));

/** The bundled libraries ask for their license to come along. */
async function licensesOf(metafiles) {
  const inputs = metafiles.flatMap(({ inputs }) => Object.keys(inputs));
  const folders = new Set(inputs.flatMap((file) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0] ?? []));
  const texts = await Promise.all([...folders].sort().map(async (folder) => {
    const { name, version, license } = JSON.parse(await readFile(`${folder}/package.json`, 'utf8'));
    const file = (await readdir(folder)).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`${name} has no license file. Its license has to be in the package.`);
    return `${name} ${version} (${license})\n\n${(await readFile(`${folder}/${file}`, 'utf8')).trim()}\n`;
  }));
  // The parsers are built from other projects, which their package does not list.
  texts.push((await readFile('src/parsers/licenses.txt', 'utf8')).replaceAll('\r', ''));
  return `Racoon includes these libraries:\n\n${texts.join(`\n${'-'.repeat(72)}\n\n`)}`;
}

if (process.argv.includes('--e2e')) {
  await build({
    ...common,
    entryPoints: ['test/e2e/index.ts'],
    outfile: 'dist/e2e/index.js',
    sourcemap: 'inline',
  });
}
