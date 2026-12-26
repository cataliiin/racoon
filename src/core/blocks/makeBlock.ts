import { createHash } from 'node:crypto';
import { decodeBytes, type RawHunk, type RawLine } from '../diff/parseDiff.ts';
import type { Block, ChangeKind, DiffLine } from '../types.ts';

export interface Context {
  readonly path: string;
  readonly oldBlob: string;
  readonly newBlob: string;
}

export function hash(...parts: readonly (string | number)[]): string {
  return hashAll(parts);
}

/** For lists of any length: too many arguments would fill the stack. */
function hashAll(parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

export function fingerprintOf(lines: readonly RawLine[]): string {
  return hashAll(lines.map((line) => `${line.kind[0]}${line.noNewline ? '\\' : ' '}${line.raw}`));
}

function changeOf(lines: readonly RawLine[]): ChangeKind {
  const added = lines.some((line) => line.kind === 'added');
  const removed = lines.some((line) => line.kind === 'removed');
  return added && removed ? 'modified' : added ? 'added' : 'removed';
}

export function numbered(hunk: RawHunk): DiffLine[] {
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  return hunk.lines.map((line) => ({
    kind: line.kind,
    text: decodeBytes(line.raw),
    ...(line.kind !== 'added' && { oldNo: oldNo++ }),
    ...(line.kind !== 'removed' && { newNo: newNo++ }),
  }));
}

/** Makes the blocks of a file, each with an identity of its own. */
export class BlockMaker {
  readonly #context: Context;
  readonly #isNewFile: boolean;
  readonly #seen = new Map<string, number>();

  constructor(context: Context, isNewFile: boolean) {
    this.#context = context;
    this.#isNewFile = isNewFile;
  }

  /** @param label its name, or what tells it from its lines */
  make(hunk: RawHunk, label: string | null | ((lines: readonly DiffLine[]) => string | null)): Block {
    const { path, oldBlob, newBlob } = this.#context;
    const { oldCount, newStart, newCount } = hunk;
    // A new file has no old place, so the order of its blocks tells equal ones apart.
    const oldStart = this.#isNewFile ? 0 : hunk.oldStart;
    const print = fingerprintOf(hunk.lines);
    const twin = `${oldStart} ${print}`;
    const occurrence = this.#seen.get(twin) ?? 0;
    this.#seen.set(twin, occurrence + 1);
    // The same code twice in one place: an Ok for one must not count for the other.
    const fingerprint = this.#isNewFile || occurrence === 0 ? print : hash(print, occurrence);
    const lines = numbered(hunk);
    return {
      id: this.#isNewFile ? hash(path, 'new', occurrence, fingerprint) : hash(path, oldBlob, oldStart, fingerprint),
      path, kind: 'code', change: changeOf(hunk.lines), label: typeof label === 'function' ? label(lines) : label,
      oldStart, oldCount, newStart, newCount, lines, fingerprint, oldBlob, newBlob, inNewFile: this.#isNewFile,
    };
  }
}
