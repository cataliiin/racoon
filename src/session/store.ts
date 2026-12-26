import { readFile, rename } from 'node:fs/promises';
import type { Approvals, FileApprovals } from '../core/review/approvals.ts';
import type { MessageForm } from '../core/review/message.ts';
import type { OutsideChange } from '../core/edits/proposal.ts';
import type { Swap } from '../core/edits/revert.ts';
import type { Anchor, Block, Thread } from '../core/types.ts';
import { replaceFile } from './replaceFile.ts';

/** A block whose current text was written by the user. */
export interface OwnBlock {
  readonly path: string;
  readonly fingerprint: string;
  /** What it takes to go back. Missing on blocks changed along with another one. */
  readonly edit?: OwnEdit;
}

interface OwnEdit {
  /** Hash of the file right after the edit; line numbers hold as long as it is the same. */
  readonly file: string;
  /** The first line of the block when the edit was made. */
  readonly start: number;
  /** Turns the edit back, in the file as it was right after it. */
  readonly change: OutsideChange;
  readonly outside: readonly OutsideChange[];
  /** How many of those come before the block: once it is deleted, all may be at the same line. */
  readonly above?: number;
  /** The block that was there before. */
  readonly fingerprint: string;
  readonly approved: boolean;
  readonly own?: OwnBlock;
}

/** A block the user took out of the project by putting its old code back. */
export interface Reverted {
  readonly id: string;
  /** The version the block was compared with; compared with another one it means nothing. */
  readonly base: string;
  readonly block: Block;
  /** `created`: the deleted file is back. `deleted`: the new file had nothing else in it. */
  readonly kind: 'lines' | 'created' | 'deleted';
  /** For `created`, `now` is the whole file; for `deleted`, `undo` is. */
  swap: Swap;
  /** Hash of the file as it was when the lines in `swap` were right. */
  file: string;
  readonly mode: number;
  /** The comments the block had. */
  readonly threads: readonly Thread[];
  readonly own?: OwnBlock;
}

/** A block as it was when it was marked Ok, to show what changed since. */
export interface Seen {
  readonly base: string;
  readonly from: Anchor;
  /** Only the place is kept, not the code. */
  readonly short?: true;
}

const MAX_SEEN = 5_000;
/** Lines of code kept for one block, and for all together. */
const MAX_SEEN_LINES = [1_000, 10_000] as const;

/** Keeps the saved review small: the oldest go first, and before that their code. */
export function limitSeen(seen: readonly Seen[]): Seen[] {
  let room: number = MAX_SEEN_LINES[1];
  const kept: Seen[] = [];
  for (const item of seen.slice(-MAX_SEEN).toReversed()) {
    const lines = item.from.code.length;
    const fits = !item.short && lines <= MAX_SEEN_LINES[0] && lines <= room;
    if (fits) room -= lines;
    kept.push(fits || item.short ? item : { ...item, from: { ...item.from, code: [] }, short: true });
  }
  return kept.reverse();
}

export type Scope =
  | { kind: 'uncommitted' }
  /** Everything after `base`, which is a commit or the empty tree. */
  | { kind: 'since'; base: string };

/** The last message, as it left. */
export interface SentMessage {
  readonly at: number;
  readonly count: number;
  readonly text: string;
}

export interface ReviewState {
  scope: Scope;
  approvals: Approvals;
  threads: Thread[];
  own?: OwnBlock[];
  seen?: Seen[];
  reverted?: Reverted[];
  form?: MessageForm;
  /** The note of the message stays for the next ones too. */
  keepNote?: boolean;
  lastSent?: SentMessage;
}

interface StoredState extends Omit<ReviewState, 'approvals'> {
  version: 1;
  approvals: [string, FileApprovals][];
}

export function emptyState(): ReviewState {
  return { scope: { kind: 'uncommitted' }, approvals: new Map(), threads: [] };
}

/** Keeps the review in one JSON file, replaced as a whole on every save. */
export class Store {
  readonly #file: string;
  #pending: string | null = null;
  /** What the file holds; most refreshes change nothing worth writing again. */
  #saved: string | null = null;
  #writing: Promise<void> = Promise.resolve();

  constructor(file: string) {
    this.#file = file;
  }

  /** A damaged file is set aside, never overwritten. */
  async load(): Promise<{ state: ReviewState; damagedCopy?: string }> {
    let content: string;
    try {
      content = await readFile(this.#file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: emptyState() };
      throw error;
    }
    try {
      const { version, approvals, ...rest } = JSON.parse(content) as StoredState;
      if (version !== 1 || !Array.isArray(approvals) || !Array.isArray(rest.threads) || !rest.scope) {
        throw new Error('Unknown format');
      }
      return { state: { ...rest, approvals: new Map(approvals) } };
    } catch {
      const damagedCopy = `${this.#file}.damaged-${Date.now()}`;
      await rename(this.#file, damagedCopy);
      return { state: emptyState(), damagedCopy };
    }
  }

  /** Resolves once this state, or a newer one, is on disk. */
  save(state: ReviewState): Promise<void> {
    const stored: StoredState = { version: 1, ...state, approvals: [...state.approvals] };
    this.#pending = JSON.stringify(stored);
    this.#writing = this.#writing.catch(() => {}).then(() => this.#write());
    return this.#writing;
  }

  async #write(): Promise<void> {
    const content = this.#pending;
    this.#pending = null;
    if (content === null || content === this.#saved) return;
    this.#saved = null;
    await replaceFile(this.#file, content);
    this.#saved = content;
  }
}
