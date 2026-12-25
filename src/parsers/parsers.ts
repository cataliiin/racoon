import { readFile } from 'node:fs/promises';
import path from 'node:path';
import TreeSitter from '@vscode/tree-sitter-wasm';
import { languageOf, LANGUAGES, outlineFrom, setParser } from '../core/diff/syntax.ts';

let folder: string | null = null;
let engine: Promise<void> | null = null;
const loading = new Map<string, Promise<void>>();

/** Where the `.wasm` files are. Without it, names are read from the text. */
export function useParsers(from: string): void {
  folder = from;
}

async function load(language: string, from: string): Promise<void> {
  engine ??= TreeSitter.Parser.init({ locateFile: (file) => path.join(from, file) });
  await engine;
  const grammar = await TreeSitter.Language.load(await readFile(path.join(from, `tree-sitter-${language}.wasm`)));
  const { query: source, isIndented } = LANGUAGES[language]!;
  const query = new TreeSitter.Query(grammar, source);
  const parser = new TreeSitter.Parser();
  parser.setLanguage(grammar);
  setParser(language, (text, lines) => {
    let tree: TreeSitter.Tree | null = null;
    try {
      tree = parser.parse(text);
      const root = tree?.rootNode;
      // A mistake usually spoils only the code around it, but sometimes the whole file.
      if (!root || root.type === 'ERROR' || (root.hasError && isIndented)) return null;
      return outlineFrom(query.captures(root), lines);
    } catch (error) {
      // Names are never a reason to stop the review.
      console.warn(`Racoon: the ${language} parser failed.`, error);
      return null;
    } finally {
      tree?.delete();
    }
  });
}

/** Loads the parsers for some files, each only once. One that does not load is not a reason to stop. */
export async function loadParsers(files: readonly string[]): Promise<void> {
  if (folder === null) return;
  const languages = new Set(files.map(languageOf).filter((language) => language !== null));
  for (const language of languages) {
    if (!loading.has(language)) loading.set(language, load(language, folder).catch((error: unknown) => console.warn(`Racoon: no parser for ${language}.`, error)));
  }
  await Promise.all([...languages].map((language) => loading.get(language)));
}
