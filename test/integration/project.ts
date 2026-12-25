import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { Block } from '../../src/core/types.ts';
import { findRepository } from '../../src/git/history.ts';
import { useParsers } from '../../src/parsers/parsers.ts';
import { ReviewSession } from '../../src/session/session.ts';
import { Store } from '../../src/session/store.ts';

useParsers(path.resolve(import.meta.dirname, '../../node_modules/@vscode/tree-sitter-wasm/wasm'));

/** A throwaway Git repository with a review session on top. */
export class Project {
  readonly root: string;
  readonly stateFile: string;
  readonly #temp: string;

  constructor(t: TestContext) {
    this.#temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'racoon-test-')));
    this.root = path.join(this.#temp, 'proiect cu spații');
    this.stateFile = path.join(this.#temp, 'state', 'review.json');
    mkdirSync(this.root);
    t.after(() => rmSync(this.#temp, { recursive: true, force: true, maxRetries: 10 }));
    this.git('init', '-q', '-b', 'main');
    this.git('config', 'user.name', 'Test');
    this.git('config', 'user.email', 'test@example.com');
    this.git('config', 'core.autocrlf', 'false');
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }

  write(name: string, content: string | Buffer): void {
    const target = path.join(this.root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  read(name: string): string {
    return readFileSync(path.join(this.root, name), 'utf8');
  }

  edit(name: string, from: string, to: string): void {
    const content = this.read(name);
    if (!content.includes(from)) throw new Error(`"${from}" not found in ${name}`);
    this.write(name, content.replace(from, () => to));
  }

  commit(message: string): void {
    this.git('add', '-A');
    this.git('commit', '-q', '-m', message);
  }

  async open(): Promise<ReviewSession> {
    const repository = await findRepository(this.root);
    const store = new Store(this.stateFile);
    const { state } = await store.load();
    const session = new ReviewSession(repository!, state, store);
    await session.refresh();
    if (session.error) throw new Error(session.error);
    return session;
  }
}

export function blocks(session: ReviewSession): Block[] {
  return session.snapshot.files.flatMap((file) => file.blocks);
}

export function block(session: ReviewSession, label: string): Block {
  const found = blocks(session).filter((candidate) => candidate.label === label);
  if (found.length !== 1) {
    throw new Error(`${found.length} blocks named ${label}: ${blocks(session).map((b) => b.label)}`);
  }
  return found[0]!;
}

/** `label:status` of every block, in order. */
export function statuses(session: ReviewSession): string[] {
  return blocks(session).map(
    (item) => `${item.label ?? item.note ?? item.path}:${session.status(item)}`,
  );
}

/** A function long enough for neighbours to stay in separate hunks. */
export function fn(name: string, body = 'original'): string {
  const filler = Array.from({ length: 8 }, (_, i) => `  step${i}("${name}");`).join('\n');
  return `function ${name}() {\n${filler}\n  return "${body}";\n}\n\n`;
}
