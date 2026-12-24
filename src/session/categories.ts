import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { matchEach } from '../git/ignore.ts';
import { DEFAULT_CATEGORIES, NEW_RULES } from './defaultCategories.ts';

export interface Category {
  readonly id: string;
  readonly name: string;
}

/** What no category catches; it has no rules of its own. */
export const OTHER: Category = { id: 'other', name: 'Other' };

export const CATEGORY_FILE = '.racoon-category';

interface Entry extends Category {
  /** Hash of the default rules written last. As long as the file has it, nobody edited them. */
  readonly written?: string;
}

/** What it takes to bring a deleted category back. */
export interface DeletedCategory {
  readonly entry: Category;
  readonly rules: string;
  readonly index: number;
}

/** The categories each file is in, with the number of the rule's line. */
export type Sorted = ReadonlyMap<string, ReadonlyMap<string, number>>;

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const defaultOf = (id: string) => DEFAULT_CATEGORIES.find((category) => category.id === id);

function isIndex(value: unknown): value is { version: 1; categories: Entry[] } {
  const { version, categories } = (value ?? {}) as { version?: unknown; categories?: unknown };
  return version === 1 && Array.isArray(categories) &&
    // The id becomes a file name.
    categories.every((item: Partial<Entry> | null) => typeof item?.name === 'string' && /^[a-z0-9-]+$/.test(String(item.id)));
}

/**
 * Kinds of files, the same in all projects. Each one is a text file with rules written
 * like in `.gitignore`, except that what matches is in. They stay outside the project.
 */
export class Categories {
  readonly folder: string;
  #busy: Promise<unknown> = Promise.resolve();
  #sorted: Sorted = new Map();
  #sortedFor = '';

  constructor(folder: string) {
    this.folder = folder;
  }

  fileOf(id: string): string {
    return path.join(this.folder, `${id}${CATEGORY_FILE}`);
  }

  /** One change at a time, or the later one could undo the earlier one. */
  #alone<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#busy.then(run);
    this.#busy = result.catch(() => {});
    return result;
  }

  list(): Promise<Category[]> {
    return this.#alone(async () => (await this.#read()).map(({ id, name }) => ({ id, name })));
  }

  rules(id: string): Promise<string> {
    return readFile(this.fileOf(id), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
  }

  write(id: string, rules: string): Promise<void> {
    return this.#alone(async () => {
      // It may have been deleted while its rules were still being typed.
      if ((await this.#read()).some((entry) => entry.id === id)) await this.#replace(this.fileOf(id), rules);
    });
  }

  /** Built-in categories can go back to the rules they came with. */
  canReset(id: string, rules: string): boolean {
    const original = defaultOf(id);
    return original !== undefined && original.rules !== rules;
  }

  reset(id: string): Promise<void> {
    return this.#alone(async () => {
      const original = defaultOf(id);
      if (!original) return;
      await this.#replace(this.fileOf(id), original.rules);
      const written = hashOf(original.rules);
      await this.#save((await this.#read()).map((entry) => (entry.id === id ? { ...entry, written } : entry)));
    });
  }

  /** Null when the name is empty or taken. */
  create(name: string): Promise<Category | null> {
    return this.#alone(async () => {
      const entries = await this.#read();
      const clean = this.#cleanName(name, entries);
      if (clean === null) return null;
      let base = clean.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'category';
      // Windows has names that no file can have.
      if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(base)) base = `${base}-files`;
      const taken = new Set([OTHER.id, ...DEFAULT_CATEGORIES.map(({ id }) => id), ...entries.map(({ id }) => id)]);
      let id = base;
      for (let number = 2; taken.has(id); number++) id = `${base}-${number}`;
      await this.#replace(this.fileOf(id), NEW_RULES);
      await this.#save([...entries, { id, name: clean }]);
      return { id, name: clean };
    });
  }

  /** False when the name is empty or taken. */
  rename(id: string, name: string): Promise<boolean> {
    return this.#alone(async () => {
      const entries = await this.#read();
      const clean = this.#cleanName(name, entries.filter((entry) => entry.id !== id));
      if (clean === null) return false;
      await this.#save(entries.map((entry) => (entry.id === id ? { ...entry, name: clean } : entry)));
      return true;
    });
  }

  move(id: string, by: 1 | -1): Promise<void> {
    return this.#alone(async () => {
      const entries = await this.#read();
      const from = entries.findIndex((entry) => entry.id === id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= entries.length) return;
      entries.splice(to, 0, ...entries.splice(from, 1));
      await this.#save(entries);
    });
  }

  remove(id: string): Promise<DeletedCategory | null> {
    return this.#alone(async () => {
      const entries = await this.#read();
      const index = entries.findIndex((entry) => entry.id === id);
      const entry = entries[index];
      if (!entry) return null;
      const rules = await this.rules(id);
      await this.#save(entries.filter((other) => other !== entry));
      await rm(this.fileOf(id), { force: true });
      return { entry, rules, index };
    });
  }

  restore({ entry, rules, index }: DeletedCategory): Promise<void> {
    return this.#alone(async () => {
      const entries = await this.#read();
      if (entries.some(({ id }) => id === entry.id)) return;
      await this.#replace(this.fileOf(entry.id), rules);
      entries.splice(index, 0, entry);
      await this.#save(entries);
    });
  }

  /** The built-in categories that were deleted come back, at the end. */
  restoreDefaults(): Promise<void> {
    return this.#alone(async () => {
      const entries = await this.#read();
      const missing = DEFAULT_CATEGORIES.filter(({ id }) => !entries.some((entry) => entry.id === id));
      for (const { id, rules } of missing) await this.#replace(this.fileOf(id), rules);
      await this.#save([...entries, ...missing.map(({ id, name, rules }) => ({ id, name, written: hashOf(rules) }))]);
    });
  }

  /** Adds rules at the end, where they win over the ones before. */
  add(id: string, added: readonly string[]): Promise<void> {
    return this.#alone(async () => {
      const lines = (await this.rules(id)).split(/\r?\n/);
      // An exception for the same thing has no reason to stay.
      const kept = lines.filter((line) => !added.includes(line) && !added.some((rule) => line === `!${rule}`));
      while (kept.at(-1) === '') kept.pop();
      await this.#replace(this.fileOf(id), `${[...kept, ...added].join('\n')}\n`);
    });
  }

  /** Files that no category catches are left out. */
  async sort(paths: readonly string[]): Promise<Sorted> {
    const categories = await this.list();
    const rules = await Promise.all(categories.map(({ id }) => this.rules(id)));
    // Most refreshes find the same files, and this takes several runs of Git.
    const key = JSON.stringify([categories.map(({ id }) => id), rules, paths]);
    if (key === this.#sortedFor) return this.#sorted;
    const matches = await matchEach(rules, paths, { anyCase: true });
    const sorted = new Map<string, Map<string, number>>();
    matches.forEach((matched, index) => {
      for (const [name, line] of matched) {
        const found = sorted.get(name) ?? new Map<string, number>();
        sorted.set(name, found.set(categories[index]!.id, line));
      }
    });
    this.#sorted = sorted;
    this.#sortedFor = key;
    return sorted;
  }

  #cleanName(name: string, others: readonly Category[]): string | null {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 40);
    const taken = [OTHER, ...others].some((other) => other.name.toLowerCase() === clean.toLowerCase());
    return clean === '' || taken ? null : clean;
  }

  get #index(): string {
    return path.join(this.folder, 'categories.json');
  }

  async #read(): Promise<Entry[]> {
    let content: string | null = null;
    try {
      content = await readFile(this.#index, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (content === null) return this.#start();
    let entries: Entry[];
    try {
      const stored: unknown = JSON.parse(content);
      if (!isIndex(stored)) throw new Error('Unknown format');
      entries = stored.categories;
    } catch {
      // Set aside, never overwritten; the rules are in files of their own.
      await rename(this.#index, `${this.#index}.damaged-${Date.now()}`);
      return this.#start();
    }
    return this.#upgrade(entries);
  }

  /** Rules already there are the user's, even if the list of categories got lost. */
  async #start(): Promise<Entry[]> {
    const entries: Entry[] = [];
    for (const { id, name, rules } of DEFAULT_CATEGORIES) {
      if ((await this.rules(id)) === '') await this.#replace(this.fileOf(id), rules);
      entries.push({ id, name, written: hashOf(rules) });
    }
    await this.#save(entries);
    return entries;
  }

  /** Default rules that nobody edited follow those of this version. */
  async #upgrade(entries: Entry[]): Promise<Entry[]> {
    let changed = false;
    const upgraded = await Promise.all(entries.map(async (entry) => {
      const original = defaultOf(entry.id);
      const written = original && hashOf(original.rules);
      if (!original || !entry.written || entry.written === written) return entry;
      if (hashOf(await this.rules(entry.id)) !== entry.written) return entry;
      await this.#replace(this.fileOf(entry.id), original.rules);
      changed = true;
      return { ...entry, written: written! };
    }));
    if (changed) await this.#save(upgraded);
    return upgraded;
  }

  #save(categories: readonly Entry[]): Promise<void> {
    return this.#replace(this.#index, `${JSON.stringify({ version: 1, categories }, null, 2)}\n`);
  }

  /** As a whole, so that another window never reads half a file. */
  async #replace(file: string, content: string): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, content, 'utf8');
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temp, file);
        return;
      } catch (error) {
        // On Windows an antivirus may hold the file for a moment.
        const { code } = error as NodeJS.ErrnoException;
        if (attempt === 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
    }
  }
}
