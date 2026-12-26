import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { areInPlace } from '../../core/edits/placeBlocks.ts';
import { readTable, type Table } from '../../core/formats/csv.ts';
import { highlightLines, type Token } from '../../core/formats/highlight.ts';
import { type Document, readMarkdown } from '../../core/formats/markdown.ts';
import { notebookLanguage } from '../../core/formats/notebook.ts';
import type { FileChange } from '../../core/types.ts';
import { readBlob } from '../../git/snapshot.ts';
import type { ReviewSession } from '../session.ts';

export type Colors = readonly (readonly Token[])[] | null;

/** Text, colors and structure of whole files; a hunk alone may start inside a comment or string. */
export class Highlighter {
  readonly #colors = new Map<string, Colors>();
  readonly #documents = new Map<string, Document | null>();
  readonly #languages = new Map<string, string | null>();
  readonly #tables = new Map<string, Table | 'damaged' | null>();
  /** Of the file read last: the page is made again after every letter of a comment. */
  #old: { readonly blob: string; readonly lines: readonly string[] } | null = null;

  colors(session: ReviewSession, file: FileChange): Promise<{ before: Colors; after: Colors }> {
    return this.#both(session, file, this.#colors, (name, code) => highlightLines(name, code.replaceAll('\r\n', '\n')));
  }

  documents(session: ReviewSession, file: FileChange): Promise<{ before: Document | null; after: Document | null }> {
    return this.#both(session, file, this.#documents, (_, source) => readMarkdown(source));
  }

  async language(session: ReviewSession, file: FileChange): Promise<string> {
    const { before, after } = await this.#both(session, file, this.#languages, (_, source) => notebookLanguage(source));
    return after ?? before ?? 'txt';
  }

  tables(session: ReviewSession, file: FileChange): Promise<{ before: Table | 'damaged' | null; after: Table | 'damaged' | null }> {
    return this.#both(session, file, this.#tables, (name, source) => readTable(name, source) ?? 'damaged');
  }

  /** The lines of the old version; none when there is nothing to read. */
  async oldLines(session: ReviewSession, { oldBlob: blob }: FileChange): Promise<readonly string[]> {
    if (this.#old?.blob === blob) return this.#old.lines;
    const text = await readBlob(session.repository.root, blob);
    if (!text) return [];
    const lines = text.split('\n');
    this.#old = { blob, lines };
    return lines;
  }

  async #both<T>(
    session: ReviewSession, file: FileChange, cache: Map<string, T | null>, parse: (name: string, text: string) => T | null,
  ): Promise<{ before: T | null; after: T | null }> {
    const { root } = session.repository;
    const cached = async (name: string, blob: string, read: () => Promise<string | null>) => {
      const key = `${name}\0${blob}`;
      if (!cache.has(key)) {
        const text = await read();
        // Written again since it was compared: what is here now is not this version.
        if (text !== null && blob === file.newBlob && !areInPlace(file.blocks, text.split('\n'))) return null;
        if (cache.size > 40) cache.clear();
        cache.set(key, text === null ? null : parse(name, text));
      }
      return cache.get(key) ?? null;
    };
    const [before, after] = await Promise.all([
      cached(file.oldPath ?? file.path, file.oldBlob, () => readBlob(root, file.oldBlob)),
      cached(file.path, file.newBlob, async () =>
        file.readable ? readFile(path.join(root, file.path), 'utf8').catch(() => null) : null,
      ),
    ]);
    return { before, after };
  }
}
