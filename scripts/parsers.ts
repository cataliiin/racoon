import { copyFile, readdir } from 'node:fs/promises';
import { LANGUAGES } from '../src/core/code/syntax.ts';

/** The first one also has what loads the parsers; the second is only for the languages missing from it. */
const SOURCES = ['node_modules/@vscode/tree-sitter-wasm/wasm', 'node_modules/tree-sitter-wasms/out'];

/** Puts the parser of each language in a folder, and stops if one is missing. */
export async function copyParsers(to: string): Promise<void> {
  const sources = await Promise.all(SOURCES.map(async (folder) => ({ folder, files: await readdir(folder) })));
  await Promise.all(['tree-sitter', ...Object.keys(LANGUAGES).map((language) => `tree-sitter-${language}`)].map(async (name) => {
    const source = sources.find(({ files }) => files.includes(`${name}.wasm`));
    if (!source) throw new Error(`${name}.wasm is in none of the packages with parsers.`);
    await copyFile(`${source.folder}/${name}.wasm`, `${to}/${name}.wasm`);
  }));
}
