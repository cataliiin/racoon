import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isOnePiece, joined } from '../core/blocks/onePiece.ts';
import { findSwap, growth, isRevertable, revertBlock, undoSwap } from '../core/edits/revert.ts';
import type { Block } from '../core/types.ts';
import { readOldFile } from '../git/snapshot.ts';
import type { ReviewSession } from './session.ts';
import type { OwnBlock, Reverted, ReviewState } from './store.ts';

export type RevertResult = 'reverted' | 'changed' | 'unsupported';

/** A reverted block with the line where its old code is now, from 0. */
export interface RevertedBlock {
  readonly id: string;
  readonly block: Block;
  readonly kind: Reverted['kind'];
  /** The block held code the user wrote. */
  readonly own: boolean;
  readonly line: number;
}

/** Reverts kept for Undo; the oldest ones go first. */
const MAX_REVERTED = 200;

type Review = Pick<ReviewSession,
  'repository' | 'error' | 'snapshot' | 'refresh' | 'findBlock' | 'findFile' | 'threadsOf' | 'ownOf' | 'reverted'>;

/** Puts old code back into the files of a review, and brings the changes back again. */
export class Reverts {
  readonly #review: Review;
  readonly #state: ReviewState;
  readonly #giveBack: (own: OwnBlock) => void;

  /** @param giveBack says that the user wrote a block that is back in its file */
  constructor(review: Review, state: ReviewState, giveBack: (own: OwnBlock) => void) {
    this.#review = review;
    this.#state = state;
    this.#giveBack = giveBack;
  }

  canRevert(block: Block): boolean {
    const file = this.#review.findFile(block.path);
    return file !== undefined && isRevertable(file, block);
  }

  /** Replaces the block in the file with its old code; `undoRevert` brings it back. */
  async revert(blockId: string): Promise<RevertResult> {
    await this.#review.refresh();
    const block = this.#review.findBlock(blockId);
    const file = block && this.#review.findFile(block.path);
    if (this.#review.error || !block || !file) return 'changed';
    if (!isRevertable(file, block)) return 'unsupported';
    const { base } = this.#review.snapshot;
    const target = path.join(this.#review.repository.root, block.path);
    const old = file.status === 'added' ? null
      : await readOldFile(this.#review.repository.root, base, file.oldPath ?? file.path);
    if (file.status !== 'added' && !old) return 'unsupported';

    const threads = this.#review.threadsOf(block);
    const own = this.#review.ownOf(block);
    const record = { id: randomUUID(), base, block, threads, ...(own && { own }) };
    const around = { before: [], after: [] };
    let done: Reverted;
    if (file.status === 'deleted') {
      await mkdir(path.dirname(target), { recursive: true });
      try {
        await writeFile(target, old!.content, { flag: 'wx', mode: old!.mode });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'changed';
        throw error;
      }
      done = {
        ...record, kind: 'created', mode: old!.mode, file: hashOf(old!.content),
        swap: { at: 0, now: '', undo: '', ...around },
      };
    } else {
      const info = await lstat(target).catch(() => null);
      if (!info?.isFile()) return 'changed';
      const bytes = await readFile(target);
      const result = revertBlock(bytes.toString('latin1'), block, old?.content.toString('latin1') ?? '');
      if (!result) return 'changed';
      const mode = info.mode & 0o777;
      if (file.status === 'added' && result.content === '') {
        await unlink(target);
        done = {
          ...record, kind: 'deleted', mode, file: '',
          swap: { at: 0, now: '', undo: bytes.toString('latin1'), ...around },
        };
      } else {
        const content = Buffer.from(result.content, 'latin1');
        await writeFile(target, content);
        done = { ...record, kind: 'lines', mode, file: hashOf(content), swap: result.swap };
        this.#shift(block.path, hashOf(bytes), done.file, result.swap.at, -growth(result.swap));
      }
    }
    return this.#takeOut(done);
  }

  /** Keeps what it takes to bring a change back that has just left the files. Its comments go with it. */
  async #takeOut(done: Reverted): Promise<'reverted'> {
    this.#state.reverted = [...(this.#state.reverted ?? []), done].slice(-MAX_REVERTED);
    this.#state.threads = this.#state.threads.filter((thread) => !done.threads.includes(thread));
    await this.#review.refresh();
    return 'reverted';
  }

  /** Gives a rewritten file its old code back, all its parts together; `undoRevert` works for it too. */
  async revertFile(name: string): Promise<RevertResult> {
    await this.#review.refresh();
    const file = this.#review.findFile(name);
    if (this.#review.error || !file?.rewritten) return 'changed';
    const parts = file.blocks.filter((block) => block.kind === 'code');
    if (!parts.every((block) => this.canRevert(block))) return 'unsupported';
    const target = path.join(this.#review.repository.root, name);
    const old = await readOldFile(this.#review.repository.root, this.#review.snapshot.base, file.oldPath ?? name);
    if (!old) return 'unsupported';
    const info = await lstat(target).catch(() => null);
    if (!info?.isFile()) return 'changed';
    const bytes = await readFile(target);
    let content = bytes.toString('latin1');
    // From the end, so that the places of the others stay right.
    for (const part of parts.toReversed()) {
      const result = revertBlock(content, part, old.content.toString('latin1'));
      if (!result) return 'changed';
      content = result.content;
    }
    const written = Buffer.from(content, 'latin1');
    await writeFile(target, written);
    const threads = file.blocks.flatMap((part) => this.#review.threadsOf(part));
    return this.#takeOut({
      id: randomUUID(), base: this.#review.snapshot.base, block: joined(file), threads, kind: 'lines', mode: info.mode & 0o777, file: hashOf(written),
      swap: { at: 0, now: content, undo: bytes.toString('latin1'), before: [], after: [] },
    });
  }

  /** Deletes a new file, all its parts together; `undoRevert` brings it back with its comments. */
  async deleteNewFile(name: string): Promise<RevertResult> {
    await this.#review.refresh();
    const file = this.#review.findFile(name);
    if (this.#review.error || file?.status !== 'added' || !isOnePiece(file)) return 'changed';
    if (!file.blocks.some((block) => this.canRevert(block))) return 'unsupported';
    const target = path.join(this.#review.repository.root, name);
    const info = await lstat(target).catch(() => null);
    if (!info?.isFile()) return 'changed';
    const bytes = await readFile(target);
    const block = joined(file);
    // Written to since it was read: this version was never seen.
    if (revertBlock(bytes.toString('latin1'), block, '')?.content !== '') return 'changed';
    await unlink(target);
    const threads = file.blocks.flatMap((part) => this.#review.threadsOf(part));
    return this.#takeOut({
      id: randomUUID(), base: this.#review.snapshot.base, block, threads, kind: 'deleted', mode: info.mode & 0o777, file: '',
      swap: { at: 0, now: '', undo: bytes.toString('latin1'), before: [], after: [] },
    });
  }

  /** Puts the reverted block back into the file, with its comments, to be read again. */
  async undoRevert(id: string): Promise<'restored' | 'changed'> {
    await this.#review.refresh();
    const record = this.#state.reverted?.find((item) => item.id === id);
    if (this.#review.error || !record || !this.#review.reverted().some((item) => item.id === id)) return 'changed';
    const { block, swap, mode } = record;
    const target = path.join(this.#review.repository.root, block.path);
    if (record.kind === 'deleted') {
      await mkdir(path.dirname(target), { recursive: true });
      try {
        await writeFile(target, Buffer.from(swap.undo, 'latin1'), { flag: 'wx', mode });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'changed';
        throw error;
      }
    } else {
      const bytes = await readFile(target).catch(() => null);
      if (!bytes || !(await lstat(target)).isFile()) return 'changed';
      const unchanged = hashOf(bytes) === record.file;
      if (record.kind === 'created') {
        if (!unchanged) return 'changed';
        await unlink(target);
      } else {
        const at = findSwap(bytes.toString('latin1'), swap, unchanged);
        if (at === null) return 'changed';
        const content = Buffer.from(undoSwap(bytes.toString('latin1'), swap, at), 'latin1');
        await writeFile(target, content);
        this.#shift(block.path, hashOf(bytes), hashOf(content), at, growth(swap));
      }
    }
    this.#state.reverted = this.#state.reverted!.filter((item) => item !== record);
    const known = new Set(this.#state.threads.map((thread) => thread.id));
    this.#state.threads.push(...record.threads.filter((thread) => !known.has(thread.id)));
    await this.#review.refresh();
    if (record.own && this.#review.findFile(block.path)?.blocks.some(({ fingerprint }) => fingerprint === block.fingerprint)) {
      this.#giveBack(record.own);
    }
    return 'restored';
  }

  /** Keeps the places of the other reverted blocks right after Racoon itself changes their file. */
  #shift(path: string, before: string, after: string, at: number, by: number): void {
    for (const item of this.#state.reverted ?? []) {
      if (item.kind !== 'lines' || item.block.path !== path || item.file !== before) continue;
      item.file = after;
      if (item.swap.at > at) item.swap = { ...item.swap, at: item.swap.at + by };
    }
  }

  /** The reverted blocks that can still be brought back. */
  async find(current: string): Promise<RevertedBlock[]> {
    const items = (this.#state.reverted ?? []).filter(({ base }) => base === current);
    const files = new Map<string, Promise<Buffer | null>>();
    const found: RevertedBlock[] = [];
    for (const { id, block, kind, swap, file, own } of items) {
      const target = path.join(this.#review.repository.root, block.path);
      if (!files.has(target)) files.set(target, readFile(target).catch(() => null));
      const bytes = await files.get(target)!;
      const line =
        kind === 'deleted' ? (bytes === null ? 0 : null)
        : bytes === null ? null
        : kind === 'created' ? (hashOf(bytes) === file ? 0 : null)
        : findSwap(bytes.toString('latin1'), swap, hashOf(bytes) === file);
      if (line !== null) found.push({ id, block, kind, line, own: own !== undefined });
    }
    return found.sort((a, b) => (a.block.path === b.block.path ? a.line - b.line : 0));
  }
}

export function hashOf(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
