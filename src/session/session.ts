import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyChanges, applyProposal } from '../core/edits/applyCode.ts';
import { reconcile, setApproved } from '../core/review/approvals.ts';
import { linesOf as linesOfText, type OutsideChange, placesAfter } from '../core/edits/proposal.ts';
import { findSwap, growth, isRevertable, revertBlock, undoSwap } from '../core/edits/revert.ts';
import { decidedAnchor } from '../core/review/since.ts';
import { composeMessage, DEFAULT_FORM, type MessageForm, type MessagePart, messageParts, type OutgoingComment } from '../core/review/message.ts';
import { blockOn, blockOverLines, followLines, isSamePlace, lineInOther, linesFrom, type LinesNow, overlap } from '../core/review/lines.ts';
import { hunkNamer } from '../core/diff/splitFile.ts';
import { isOnePiece, joined } from '../core/diff/onePiece.ts';
import { locate } from '../core/review/tracking.ts';
import { NOT_IN_REVIEW, type Whereabouts, whereabouts } from '../core/review/whereabouts.ts';
import {
  allBlocks, type Anchor, anchorOf, type Block, type BlockStatus, type CommentedLines, currentCode, fileAnchor, type FileChange,
  type LineRange, type Snapshot, type Thread,
} from '../core/types.ts';
import {
  countCommits, headCommit, isAncestor, objectExists, type Repository,
} from '../git/history.ts';
import { matchIgnored } from '../git/ignore.ts';
import { readOldFile, readSnapshot } from '../git/snapshot.ts';
import { type Categories, type Category, OTHER, type Sorted } from './rules/categories.ts';
import type { IgnoreRules } from './rules/ignoreRules.ts';
import { limitSeen, type OwnBlock, type Reverted, type ReviewState, type Scope, type Seen, type SentMessage, type Store } from './store.ts';

interface DraftInput {
  comment: string;
  /** Undefined: no code is proposed. */
  code?: string | undefined;
  /** Undefined: stays as it was. */
  outside?: readonly OutsideChange[] | undefined;
  /** The content of the file that the lines of `outside` are about; the current one when missing. */
  version?: string | undefined;
  /** For a new comment, the lines it is about; missing for the whole block. */
  lines?: LineRange | undefined;
  /** The block the code was written over, when the file may hold the new code already. */
  base?: Block | undefined;
}

type SendResult =
  | { kind: 'nothing' }
  /** These were sent before and their blocks have not changed since. */
  | { kind: 'ignored'; threads: Thread[] }
  | { kind: 'sent'; count: number; message: string };

type ApplyResult = 'applied' | 'review' | 'changed' | 'unsupported' | 'missing';

/** The outcome of writing the user's code: all of it verified, or mixed with unread changes. */
export interface Adopted {
  readonly complete: boolean;
  /** The project could not be read after writing, so nothing is known about the block. */
  readonly unread: boolean;
  /** The block that now holds the code; null when nothing differs from the old version. */
  readonly block: Block | null;
  /** For `undoEdit`. */
  readonly own: OwnBlock;
}

type RevertResult = 'reverted' | 'changed' | 'unsupported';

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

/** What a block was like when the user last decided about it; without the code when that was not kept. */
export interface News {
  readonly after: 'comment' | 'ok';
  readonly from: Anchor | null;
}

/** `partly`: the changes made elsewhere in the file with it are still there. */
type UndoResult = 'restored' | 'partly' | 'changed';

/** What a refresh is doing or has just done. */
export type RefreshStep =
  /** `base`: the commit the files are compared with; null when it is not known yet. */
  | { readonly kind: 'compare'; readonly base: string | null }
  | { readonly kind: 'files' | 'blocks'; readonly snapshot: Snapshot }
  | { readonly kind: 'approvals' };

export class ReviewSession {
  readonly repository: Repository;
  /** What there is to review. */
  snapshot: Snapshot = { base: '', files: [] };
  /** Changed files that the user's rules leave out of the review. */
  ignored: readonly FileChange[] = [];
  readonly rules: IgnoreRules | null;
  scopeLabel = 'Uncommitted changes';
  /** Why the list could not be refreshed. The last good list stays visible. */
  error: string | null = null;
  loaded = false;

  /** The ignored files too: what is decided about them has to be there if they come back. */
  #everything: Snapshot = { base: '', files: [] };
  /** Files that match the rules, commented ones included. */
  #matched: ReadonlySet<string> = new Set();
  #matchedFor = '';
  readonly #categories: Categories | null;
  #known: readonly Category[] = [];
  #sorted: Sorted = new Map();
  #filter: ReadonlySet<string> = new Set();
  readonly #store: Store;
  readonly #state: ReviewState;
  readonly #listeners = new Set<() => void>();
  readonly #places = new Map<string, string>();
  /** For the comments without a block, what became of their code. */
  #whereabouts = new Map<string, Whereabouts>();
  /** Blocks of the previous list, still on screen while a new one arrives. */
  #recent = new Map<string, Block>();
  #approved = new Set<string>();
  /** For blocks that changed after they were Ok: how they were then. */
  readonly #seen = new Map<string, Seen>();
  /** What Ok closed, for as long as the project stays open, so that taking it back loses nothing. */
  readonly #settled = new Map<string, { threads: readonly Thread[]; seen: Seen | undefined }>();
  /** Answered requests that Next has already led to; they do not come first again. */
  readonly #visited = new Set<string>();
  /** To find files and blocks of the review by name; made again for each snapshot. */
  #index: { snapshot: Snapshot; blocks: Map<string, Block>; files: Map<string, FileChange> } | null = null;
  #reverted: readonly RevertedBlock[] = [];
  /** Takes the last message back; only while the project stays open. */
  #takeBack: (() => void) | null = null;
  #running: Promise<void> | null = null;
  #queued: Promise<void> | null = null;

  constructor(repository: Repository, state: ReviewState, store: Store, rules: IgnoreRules | null = null, categories: Categories | null = null) {
    this.repository = repository;
    this.#state = state;
    this.#store = store;
    this.rules = rules;
    this.#categories = categories;
  }

  /** Tells how a refresh is going, to show it. */
  onStep: ((step: RefreshStep) => void) | null = null;

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    if (this.#state.seen) this.#state.seen = limitSeen(this.#state.seen);
    // A failed save must not stop the review; the next change tries again.
    this.#store.save(this.#state).catch((error: Error) => {
      this.error = `The review could not be saved: ${error.message}`;
      this.#notify();
    });
    this.#notify();
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Waits until everything decided so far is on disk. */
  flush(): Promise<void> {
    return this.#store.save(this.#state);
  }

  // --- Reading the project ---

  get scope(): Scope {
    return this.#state.scope;
  }

  async setScope(scope: Scope): Promise<void> {
    this.#state.scope = scope;
    // Other changes may be of other kinds, and a filter that is forgotten hides them.
    this.#filter = new Set();
    await this.refresh();
  }

  /** Requests made while a refresh is running share a single follow-up. */
  refresh(): Promise<void> {
    if (!this.#running) {
      this.#running = this.#refresh().finally(() => (this.#running = null));
      return this.#running;
    }
    this.#queued ??= this.#running.then(() => {
      this.#queued = null;
      return this.refresh();
    });
    return this.#queued;
  }

  async #refresh(): Promise<void> {
    try {
      const { root, emptyTree } = this.repository;
      const { scope } = this.#state;
      const head = await headCommit(root);
      const base = scope.kind === 'since' ? scope.base : (head ?? emptyTree);
      if (scope.kind === 'since' && base !== emptyTree && !(await objectExists(root, base))) {
        throw new Error('The commit this review starts from no longer exists. Choose another starting point.');
      }
      this.onStep?.({ kind: 'compare', base: base === emptyTree ? '' : base });
      const snapshot = await readSnapshot(this.repository, base);
      if (snapshot.files.length > 0) {
        this.onStep?.({ kind: 'files', snapshot });
        this.onStep?.({ kind: 'blocks', snapshot });
      }
      const scopeLabel = await this.#describeScope(scope, head);
      const [found] = await Promise.all([this.#look(snapshot), this.#match(snapshot), this.#sort(snapshot)]);
      if (this.#state.approvals.size > 0) this.onStep?.({ kind: 'approvals' });
      const reverted = await this.#findReverted(base);
      // The scope may have been switched while Git was working. From here on nothing waits, so
      // whatever the user decides is about the old list or the new one, never about half of each.
      if (scope !== this.#state.scope) return this.#refresh();

      const { approved, approvals } = reconcile(this.#state.approvals, snapshot);
      const ids = new Set(allBlocks(snapshot).map((block) => block.id));
      const previous = allBlocks(this.snapshot);
      if (previous.some((block) => !ids.has(block.id))) {
        this.#recent = new Map(previous.map((block) => [block.id, block]));
      }
      this.#everything = snapshot;
      this.#whereabouts = found;
      this.#leaveOutIgnored();
      this.scopeLabel = scopeLabel;
      this.#approved = approved;
      this.#state.approvals = approvals;
      const texts = new Set(allBlocks(snapshot).map((block) => `${block.path}\0${block.fingerprint}`));
      this.#state.own = this.#state.own?.filter((item) => texts.has(`${item.path}\0${item.fingerprint}`)) ?? [];
      this.#reverted = reverted;
      this.#locateThreads();
      this.error = null;
      this.loaded = true;
      this.#changed();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.loaded = true;
      this.#notify();
    }
  }

  async #describeScope(scope: Scope, head: string | null): Promise<string> {
    if (scope.kind === 'uncommitted' || !head) return 'Uncommitted changes';
    const { root, emptyTree } = this.repository;
    const base = scope.base === emptyTree ? null : scope.base;
    if (base && !(await isAncestor(root, base, head))) {
      return `Since ${base.slice(0, 7)} (not on the current branch)`;
    }
    const count = await countCommits(root, base);
    if (count === 0) return 'Uncommitted changes';
    return count === 1 ? 'Last commit' : `Last ${count} commits`;
  }

  #locateThreads(): void {
    this.#places.clear();
    for (const thread of this.#state.threads) {
      if (thread.track.kind === 'file') {
        const { path } = thread.track;
        const { files } = this.#everything;
        const file = files.find((other) => other.path === path) ?? files.find((other) => other.oldPath === path);
        if (file) thread.track = fileAnchor(file);
        continue;
      }
      const block = this.#blockFor(thread, this.#everything);
      if (block) {
        this.#places.set(thread.id, block.id);
        thread.track = anchorOf(block);
      } else if (thread.origin.kind === 'lines') this.#moveLines(thread);
    }
    this.#locateSeen();
    this.#leaveOutIgnored();
  }

  /** The block a comment belongs to now. One on lines that had not changed can get a block only later. */
  #blockFor({ id, track, origin, lines }: Thread, snapshot: Snapshot): Block | null {
    const located = track.kind === 'lines' ? null : locate(track, snapshot);
    if (located || origin.kind !== 'lines' || !lines) return located;
    const file = snapshot.files.find(({ path }) => path === origin.path);
    const over = blockOverLines(origin, file);
    if (over || !file || file.oldBlob === origin.oldBlob) return over;
    // Compared with another version, only what the lines say tells where they are.
    const start = this.#whereabouts.get(id)?.start;
    return start ? blockOn(file, start, lines.code.length) : null;
  }

  /** Unchanged lines keep the numbers they have now, to be found from there the next time. */
  #moveLines(thread: Thread): void {
    const start = this.#whereabouts.get(thread.id)?.start;
    const file = this.#everything.files.find(({ path }) => path === thread.origin.path);
    if (!start || !thread.lines) return;
    thread.origin = {
      ...thread.origin, newStart: start,
      ...(file && { oldStart: lineInOther(file, start, 'new'), oldBlob: file.oldBlob, newBlob: file.newBlob }),
    };
    thread.track = thread.origin;
    thread.lines = { ...thread.lines, start };
  }

  /** Finds the blocks that changed after they were Ok. */
  #locateSeen(): void {
    this.#seen.clear();
    const { base } = this.#everything;
    const files = new Map(this.#everything.files.map((file) => [file.path, file]));
    const settled = new Map<string, Block[]>();
    for (const block of allBlocks(this.#everything)) {
      if (!this.#approved.has(block.id)) continue;
      const key = `${block.path}\0${block.fingerprint}`;
      settled.set(key, [...(settled.get(key) ?? []), block]);
    }
    const known = new Set<string>();
    this.#state.seen = (this.#state.seen ?? []).flatMap((item) => {
      const { from } = item;
      const key = `${from.path}\0${from.fingerprint}`;
      const place = `${key}\0${from.oldBlob}\0${from.oldStart}\0${from.newStart}`;
      if (known.has(place)) return [];
      known.add(place);
      const file = files.get(from.path);
      const same = settled.get(key);
      if (same) {
        // Still Ok, but maybe compared with another version of the file by now.
        const [block] = same;
        return same.length > 1 || block!.oldBlob === from.oldBlob ? [item] : [{ base, from: decidedAnchor(block!, file) }];
      }
      const comparable = file && (from.inNewFile ? file.status === 'added' : file.oldBlob === from.oldBlob);
      const block = comparable ? locate(from, { base, files: [file] }) : null;
      if (block && !this.#approved.has(block.id)) this.#seen.set(block.id, item);
      // Its change is gone. Seen from another starting point, it may still be there.
      return block || item.base !== base ? [item] : [];
    });
  }

  /** Looks in the files for the code of the comments that have no block. */
  async #look(snapshot: Snapshot): Promise<Map<string, Whereabouts>> {
    // For lines without a block, where they are also tells whether they have one now.
    const loose = this.#state.threads.filter((thread) => thread.track.kind !== 'file' &&
      (thread.origin.kind === 'lines' || !this.#blockFor(thread, snapshot)));
    const files = new Map<string, Promise<string | null>>();
    const found = new Map<string, Whereabouts>();
    for (const thread of loose) {
      const name = thread.track.path;
      if (!files.has(name)) files.set(name, readFile(path.join(this.repository.root, name), 'utf8').catch(() => null));
      const file = snapshot.files.find(({ path }) => path === name);
      const { origin } = thread;
      const exact = origin.kind === 'lines' && file?.oldBlob === origin.oldBlob ? lineInOther(file, origin.oldStart, 'old') : null;
      found.set(thread.id, whereabouts(thread, await files.get(name)!, exact));
    }
    return found;
  }

  async #match(snapshot: Snapshot): Promise<void> {
    const rules = (await this.rules?.read()) ?? '';
    const paths = snapshot.files.map((file) => file.path);
    // Most refreshes find the same files, and this takes another run of Git.
    const key = JSON.stringify([rules, paths]);
    if (key === this.#matchedFor) return;
    this.#matched = new Set((await matchIgnored(rules, paths)).keys());
    this.#matchedFor = key;
  }

  async #sort(snapshot: Snapshot): Promise<void> {
    if (!this.#categories) return;
    // Files that are listed only for their comments or reverted blocks are of some kind too.
    const others = [
      ...this.#state.threads.map((thread) => thread.track.path), ...(this.#state.reverted ?? []).map(({ block }) => block.path),
    ];
    const paths = [...new Set([...snapshot.files.map((file) => file.path), ...others])].sort();
    this.#sorted = await this.#categories.sort(paths);
    this.#known = [...await this.#categories.list(), OTHER];
    // A deleted category cannot be unticked anymore.
    const left = [...this.#filter].filter((id) => this.#known.some((category) => category.id === id));
    if (left.length < this.#filter.size) this.#filter = new Set(left);
  }

  /** After the categories have changed; the project is not read again. */
  async sortAgain(): Promise<void> {
    await this.#sort(this.#everything);
    this.#notify();
  }

  /** A file with comments stays in the review whatever the rules say, or they would get lost. */
  #leaveOutIgnored(): void {
    const { base, files } = this.#everything;
    const commented = new Set(this.#state.threads.map((thread) => thread.track.path));
    const isIgnored = (file: FileChange) => this.#matched.has(file.path) && !commented.has(file.path);
    this.ignored = files.filter(isIgnored);
    this.snapshot = this.ignored.length === 0 ? this.#everything : { base, files: files.filter((file) => !isIgnored(file)) };
  }

  /** The rules cover the file, but it has comments. */
  isKeptForComments(path: string): boolean {
    return this.#matched.has(path) && this.findFile(path) !== undefined;
  }

  // --- Looking at some kinds of files only ---

  /** All the categories in the user's order, then the one for the rest. */
  get categories(): readonly Category[] {
    return this.#known;
  }

  /** The categories of a file, at least one, with the line of the rule for each. */
  categoriesOf(path: string): ReadonlyMap<string, number> {
    return this.#sorted.get(path) ?? new Map([[OTHER.id, 0]]);
  }

  /** The categories shown; none stands for everything. */
  get filter(): ReadonlySet<string> {
    return this.#filter;
  }

  /** Changes only what is on screen: decisions, comments and the message stay as they are. */
  setFilter(ids: Iterable<string>): void {
    this.#filter = new Set(ids);
    this.#notify();
  }

  isShown(path: string): boolean {
    return this.#filter.size === 0 || [...this.categoriesOf(path).keys()].some((id) => this.#filter.has(id));
  }

  // --- Looking things up ---

  #indexed() {
    const { snapshot } = this;
    if (this.#index?.snapshot !== snapshot) {
      this.#index = {
        snapshot,
        blocks: new Map(allBlocks(snapshot).map((block) => [block.id, block])),
        files: new Map(snapshot.files.map((file) => [file.path, file])),
      };
    }
    return this.#index;
  }

  findBlock(id: string): Block | undefined {
    return this.#indexed().blocks.get(id);
  }

  findFile(path: string): FileChange | undefined {
    return this.#indexed().files.get(path);
  }

  threadsOf(block: Block): Thread[] {
    return this.#state.threads.filter((thread) => this.#places.get(thread.id) === block.id);
  }

  /** The draft about a whole block, which also holds the code proposed for it. */
  draftOf(block: Block): Thread | undefined {
    return this.threadsOf(block).find((thread) => thread.state === 'draft' && !thread.lines);
  }

  /** The draft about exactly these lines of a block. */
  draftOn(block: Block, lines: LineRange): Thread | undefined {
    return this.threadsOf(block).find((thread) => thread.state === 'draft' && thread.lines && isSamePlace(this.linesOf(thread), lines));
  }

  /** Where the lines of a comment are now; null when it has none, or when they cannot be told apart anymore. */
  linesOf(thread: Thread): LinesNow | null {
    const { lines, origin } = thread;
    if (!lines) return null;
    const block = this.blockOf(thread);
    if (block) return followLines(lines, origin, block);
    const start = this.whereabouts(thread)?.start;
    return start && lines.side === 'new' ? { side: 'new', start, count: lines.code.length, changed: false } : null;
  }

  /** Comments that are not tied to a block, by the file they were made in. */
  looseThreads(path?: string): Thread[] {
    return this.#state.threads.filter(
      (thread) =>
        thread.track.kind !== 'file' &&
        !this.#places.has(thread.id) && (path === undefined || thread.track.path === path),
      // Where they were in the file, also for one that was closed and came back.
    ).sort(({ track: a }, { track: b }) => (a.path === b.path ? a.newStart - b.newStart : a.path < b.path ? -1 : 1));
  }

  /** What became of the code of a comment without a block; null for the others. */
  whereabouts(thread: Thread): Whereabouts | null {
    if (thread.track.kind === 'file' || this.#places.has(thread.id)) return null;
    return this.#whereabouts.get(thread.id) ?? NOT_IN_REVIEW;
  }

  /** Requests without a block, which only the user can tell are settled. */
  get unsettled(): Thread[] {
    // What was said about the user's own code asks for nothing.
    return this.looseThreads().filter((thread) => thread.state === 'sent' && !thread.own);
  }

  /** Comments about a whole file. */
  fileThreads(path?: string): Thread[] {
    return this.#state.threads.filter(
      ({ track }) => track.kind === 'file' && (path === undefined || track.path === path),
    );
  }

  /** What is decided together with a block: all the parts of a new file, otherwise only itself. */
  pieceOf(block: Block): readonly Block[] {
    const file = this.findFile(block.path);
    return file && isOnePiece(file) ? file.blocks : [block];
  }

  /** What Ok is about: the parts to read first, and only then those the agent was asked to change. */
  toApprove(block: Block): readonly Block[] {
    const parts = this.pieceOf(block);
    const unread = parts.filter((part) => this.status(part) === 'needs_review');
    return unread.length > 0 ? unread : parts.filter((part) => this.status(part) === 'sent');
  }

  /** The status of all that is decided together with a block. */
  pieceStatus(block: Block): BlockStatus {
    const found = new Set(this.pieceOf(block).map((part) => this.status(part)));
    return (['needs_review', 'draft', 'sent'] as const).find((status) => found.has(status)) ?? 'ok';
  }

  /** Those that are Ok, or those that are not yet. What is decided as a whole is looked at only once. */
  filterOk(blocks: readonly Block[], isOk: boolean): Block[] {
    const pieces = new Map<string, boolean>();
    return blocks.filter((block) => {
      const known = pieces.get(block.path);
      if (known !== undefined) return known === isOk;
      const ok = this.pieceStatus(block) === 'ok';
      if (isOnePiece(this.findFile(block.path))) pieces.set(block.path, ok);
      return ok === isOk;
    });
  }

  /** Where Next and Previous stop in a file: at its blocks, those of a new one too. */
  stopsIn(file: FileChange, withOk: boolean): readonly Block[] {
    return withOk ? file.blocks : file.blocks.filter((block) => this.status(block) !== 'ok');
  }

  /** Every block of the file is OK. */
  isFileOk(path: string): boolean {
    const blocks = this.findFile(path)?.blocks ?? [];
    return blocks.length > 0 && blocks.every((block) => this.status(block) === 'ok');
  }

  blockOf(thread: Thread): Block | undefined {
    const id = this.#places.get(thread.id);
    return id === undefined ? undefined : this.findBlock(id);
  }

  /** The code is no longer what the comment was written about. */
  changedSince(thread: Thread): boolean {
    if (thread.track.kind === 'file') return thread.track.fingerprint !== thread.origin.fingerprint;
    return this.blockOf(thread)?.fingerprint !== thread.origin.fingerprint;
  }

  /** The same for the lines of the comment, when it has any: the rest of the block may have changed without them. */
  isTouched(thread: Thread): boolean {
    if (!thread.lines || !this.blockOf(thread)) return this.changedSince(thread);
    return this.linesOf(thread)?.changed ?? true;
  }

  /** What happened to a block since the user last decided about it; null when it did not change, or was never read. */
  newsOf(block: Block): News | null {
    if (this.#approved.has(block.id)) return null;
    const threads = this.threadsOf(block);
    if (threads.some((thread) => thread.state === 'sent' && !this.changedSince(thread))) return null;
    // Lines without a block can get one because of a change next to them, which is no answer.
    const last = threads.findLast((thread) => this.changedSince(thread) && (thread.origin.kind !== 'lines' || this.isTouched(thread)));
    if (last) return { after: 'comment', from: last.origin };
    const seen = this.#seen.get(block.id);
    return seen && seen.from.fingerprint !== block.fingerprint ? { after: 'ok', from: seen.short ? null : seen.from } : null;
  }

  /** The code changed after a request about it, and the user has not decided yet. */
  isAnswered(block: Block): boolean {
    return this.status(block) === 'needs_review' && this.newsOf(block)?.after === 'comment';
  }

  /** Requests that are still open, and how many of them had their code changed. */
  get requests(): { changed: number; total: number } {
    const open = this.#state.threads.filter((thread) => thread.state === 'sent' && !thread.own &&
      !(thread.track.kind === 'file' && this.isFileOk(thread.track.path)));
    return {
      total: open.length,
      changed: open.filter((thread) => {
        const where = this.whereabouts(thread);
        return where ? !where.present : this.isTouched(thread);
      }).length,
    };
  }

  status(block: Block): BlockStatus {
    const threads = this.threadsOf(block);
    if (threads.some((thread) => thread.state === 'draft')) return 'draft';
    if (this.#approved.has(block.id)) return 'ok';
    return threads.some((thread) => !this.changedSince(thread)) ? 'sent' : 'needs_review';
  }

  /** The user wrote this block and nobody has changed it since. */
  isOwn(block: Block): boolean {
    return this.ownOf(block) !== undefined;
  }

  ownOf(block: Block): OwnBlock | undefined {
    return this.#state.own?.find((item) => item.path === block.path && item.fingerprint === block.fingerprint);
  }

  /** Counts a new file once. Blocks taken out of the project count as done, as long as they can be brought back. */
  progress(blocks?: readonly Block[]): { done: number; total: number } {
    const listed = blocks ?? allBlocks(this.snapshot);
    const pieces = new Set<string>();
    const all = listed.filter((block) => {
      if (!isOnePiece(this.findFile(block.path))) return true;
      return !pieces.has(block.path) && pieces.add(block.path);
    });
    const gone = blocks ? 0 : this.#reverted.length;
    return {
      done: all.filter((block) => this.pieceStatus(block) === 'ok').length + gone,
      total: all.length + gone,
    };
  }

  /** Blocks whose old code the user put back, where it still is. */
  reverted(path?: string): readonly RevertedBlock[] {
    return path === undefined ? this.#reverted : this.#reverted.filter(({ block }) => block.path === path);
  }

  get drafts(): Thread[] {
    return this.#state.threads.filter((thread) => thread.state === 'draft');
  }

  /** Drafts that go into the next message. */
  get leaving(): Thread[] {
    return this.drafts.filter((thread) => !thread.held);
  }

  /** Sent before, but the agent has not touched their code. */
  get unanswered(): Thread[] {
    return this.#state.threads.filter(
      (thread) =>
        thread.state === 'sent' &&
        !thread.own &&
        (thread.track.kind === 'file' ? this.findFile(thread.track.path) : this.blockOf(thread)) &&
        !this.isTouched(thread),
    );
  }

  /** The next block to read, among the files shown, after the given one or from a position on, starting over at the end. */
  nextToReview(after?: string | number): Block | undefined {
    return this.nextAnswer(after) ??
      this.#from(after).find((block) => this.status(block) === 'needs_review' && this.isShown(block.path));
  }

  /** Like `nextToReview`, only for blocks that changed after a comment, each of them once. */
  nextAnswer(after?: string | number): Block | undefined {
    return this.#from(after).find((block) =>
      !this.#visited.has(block.id) && this.isShown(block.path) && this.isAnswered(block));
  }

  /** The user was led to this block. */
  visit(blockId: string): void {
    const block = this.findBlock(blockId);
    if (!block || this.#visited.has(blockId) || !this.isAnswered(block)) return;
    this.#visited.add(blockId);
    this.#notify();
  }

  #from(after: string | number | undefined): Block[] {
    const blocks = allBlocks(this.snapshot);
    const start = typeof after === 'number' ? after : blocks.findIndex((block) => block.id === after) + 1;
    return [...blocks.slice(start), ...blocks.slice(0, start)];
  }

  // --- Deciding ---

  /** False when the block shown is no longer the one in the project. */
  approve(blockId: string): boolean {
    const block = this.findBlock(blockId);
    if (!block) return false;
    this.#settle([block]);
    this.#changed();
    return true;
  }

  /**
   * Approves several blocks at once. Blocks with an unsent draft are left alone:
   * nobody was asked about the draft.
   */
  approveAll(blocks: readonly Block[]): { approved: Block[]; drafted: Block[]; undo: () => void } {
    const open = blocks.filter((block) => this.findBlock(block.id) && this.status(block) !== 'ok');
    const drafted = open.filter((block) => this.status(block) === 'draft');
    const approved = open.filter((block) => this.status(block) !== 'draft');
    const closed = this.#settle(approved);
    this.#changed();
    return {
      approved,
      drafted,
      undo: () => {
        for (const block of approved) if (this.findBlock(block.id)) this.#reopen(block);
        const known = new Set(this.#state.threads.map((thread) => thread.id));
        this.#state.threads.push(...[...closed].filter((thread) => !known.has(thread.id)));
        this.#locateThreads();
        this.#changed();
      },
    };
  }

  /** Takes back the OK of several blocks; the code stays as it is. */
  withdrawAll(blocks: readonly Block[]): void {
    for (const block of blocks) if (this.findBlock(block.id)) this.#reopen(block);
    this.#changed();
  }

  withdrawApproval(blockId: string): void {
    const block = this.findBlock(blockId);
    if (!block) return;
    this.#reopen(block);
    this.#changed();
  }

  /** Marks blocks Ok, which closes everything said about them. */
  #settle(blocks: readonly Block[]): Set<Thread> {
    const closed = new Set<Thread>();
    for (const block of blocks) {
      const threads = this.threadsOf(block);
      for (const thread of threads) closed.add(thread);
      // A draft is deleted only after the user has agreed to it.
      this.#settled.set(block.id, { threads: threads.filter(({ state }) => state === 'sent'), seen: this.#seen.get(block.id) });
    }
    this.#state.threads = this.#state.threads.filter((thread) => !closed.has(thread));
    for (const block of blocks) this.#setApproved(block, true);
    return closed;
  }

  /** Takes an Ok back, with the requests it had closed. */
  #reopen(block: Block): void {
    this.#setApproved(block, false);
    const settled = this.#settled.get(block.id);
    this.#settled.delete(block.id);
    if (!settled) return;
    for (const thread of settled.threads) {
      if (this.#thread(thread.id)) continue;
      this.#state.threads.push(thread);
      this.#places.set(thread.id, block.id);
    }
    if (settled.seen) this.#addSeen(block, settled.seen);
  }

  #addSeen(block: Block, seen: Seen): void {
    (this.#state.seen ??= []).push(seen);
    this.#seen.set(block.id, seen);
  }

  #dropSeen(block: Block): Seen | undefined {
    const seen = this.#seen.get(block.id);
    if (!seen) return undefined;
    this.#seen.delete(block.id);
    // Its code may have been let go since, which makes another item of it.
    this.#state.seen = this.#state.seen!.filter(({ from }) => from.path !== seen.from.path ||
      from.fingerprint !== seen.from.fingerprint || from.oldStart !== seen.from.oldStart || from.newStart !== seen.from.newStart);
    return seen;
  }

  #setApproved(block: Block, ok: boolean): void {
    const file = this.findFile(block.path);
    if (ok) {
      this.#dropSeen(block);
      (this.#state.seen ??= []).push({ base: this.snapshot.base, from: { ...decidedAnchor(block, file), removed: [] } });
    } else if (this.#approved.has(block.id)) {
      this.#state.seen = this.#state.seen?.filter(({ from }) => from.path !== block.path || from.fingerprint !== block.fingerprint) ?? [];
    }
    if (file) setApproved(this.#state.approvals, this.snapshot.base, file, block, ok);
    if (ok) this.#approved.add(block.id);
    else this.#approved.delete(block.id);
  }

  findThread(id: string): Thread | undefined {
    return this.#thread(id);
  }

  #thread(id: string): Thread | undefined {
    return this.#state.threads.find((thread) => thread.id === id);
  }

  #remove(thread: Thread): void {
    this.#state.threads = this.#state.threads.filter((other) => other !== thread);
  }

  /**
   * Creates, updates or, once emptied, removes a draft. The block may have changed
   * while the user was writing: the text is then kept with its successor, or at
   * file level.
   */
  saveDraft(blockId: string, input: DraftInput, threadId?: string): boolean {
    const known = threadId === undefined ? undefined : this.#thread(threadId);
    let existing = known?.state === 'draft' ? known : undefined;
    const written = input.base ?? this.findBlock(blockId) ?? this.#recent.get(blockId);
    let block = existing && this.blockOf(existing);
    if (!existing) {
      if (!written) return false;
      block = locate(anchorOf(written), this.snapshot) ?? undefined;
      existing = block && !input.lines ? this.draftOf(block) : undefined;
    }
    const lines = existing || !input.lines ? null : linesFrom(written!, input.lines);
    if (input.lines && !existing && !lines) return false;
    const anchor = existing?.origin ?? this.#anchor(written!);
    const target = input.base ?? block;
    const current = (target ? currentCode(target) : anchor.code).join('\n').replaceAll('\r', '');
    const outside = input.outside ?? existing?.outside ?? [];
    const proposes = input.code !== undefined && (input.code !== current || outside.length > 0);
    if (input.comment.trim() === '' && !proposes) {
      if (existing) this.#remove(existing);
      this.#changed();
      return true;
    }
    const thread: Thread = existing ?? {
      // The page may already know a comment on some lines by a name of its own.
      id: lines && threadId !== undefined && !known ? threadId : randomUUID(),
      state: 'draft', comment: '', ...(lines && { lines }), origin: anchor, track: anchor,
    };
    // New code is written on top of the version now in the file.
    if (proposes && target && input.outside) {
      const moved = input.version !== undefined && input.version !== target.newBlob;
      // The file changed while the user was writing: these lines are still about the old one.
      thread.origin = moved ? { ...thread.origin, newBlob: input.version! } : this.#anchor(target);
    }
    if (input.base) thread.track = anchorOf(input.base);
    thread.comment = input.comment;
    if (proposes) {
      thread.code = input.code!;
      thread.outside = outside;
    } else {
      delete thread.code;
      delete thread.outside;
    }
    if (!existing) {
      this.#state.threads.push(thread);
      if (block) {
        this.#places.set(thread.id, block.id);
        thread.track = anchorOf(target!);
        // A remark next to one's own code does not question it.
        if (this.isOwn(target!)) thread.own = true;
        else this.#setApproved(target!, false);
      }
    }
    if (proposes) delete thread.own;
    this.#changed();
    return true;
  }

  /** Like `saveDraft`, for the comment alone; code already proposed stays. */
  saveComment(blockId: string, comment: string, threadId?: string): boolean {
    const block = this.findBlock(blockId);
    const draft =
      this.drafts.find((thread) => thread.id === threadId) ?? (block && this.draftOf(block));
    return this.saveDraft(blockId, { comment, code: draft?.code }, draft?.id ?? threadId);
  }

  /**
   * Like `saveDraft`, for a comment on some lines of a block.
   * @param threadId of the draft to change, or the one a new draft gets
   */
  saveLineDraft(blockId: string, lines: LineRange, comment: string, threadId?: string): boolean {
    return this.saveDraft(blockId, { comment, lines }, threadId);
  }

  /**
   * A new comment on lines that did not change, and so are in no block.
   * @param start where they are in the text the user sees, which may not be saved yet
   */
  async commentUnchanged(name: string, start: number, code: readonly string[], comment: string): Promise<boolean> {
    if (comment.trim() === '' || code.length === 0) return false;
    const content = await readFile(path.join(this.repository.root, name), 'utf8').catch(() => null);
    const file = this.findFile(name);
    if (content === null || !file) return false;
    const lines = linesOfText(content);
    const fits = (at: number) => code.every((text, index) => lines[at - 1 + index] === text.replace(/\r$/, ''));
    const places = lines.map((_, index) => index + 1).filter(fits);
    const at = places.sort((a, b) => Math.abs(a - start) - Math.abs(b - start))[0];
    if (at === undefined || blockOn(file, at, code.length)) return false;
    const text = lines.slice(at - 1, at - 1 + code.length);
    const oldStart = lineInOther(file, at, 'new');
    const origin: Anchor = {
      path: name, kind: 'lines', inNewFile: false, oldBlob: file.oldBlob, newBlob: file.newBlob,
      label: hunkNamer(name, lines)(text.map((line, index) => ({ kind: 'added', text: line, newNo: at + index })), at - 1),
      fingerprint: createHash('sha256').update(text.join('\n')).digest('hex'),
      oldStart, oldCount: text.length, newStart: at, newCount: text.length,
      code: text, removed: [], around: [lines[at - 2] ?? '', lines[at - 1 + text.length] ?? ''],
    };
    const thread: Thread = { id: randomUUID(), state: 'draft', comment, lines: { side: 'new', start: at, code: text }, origin, track: origin };
    this.#whereabouts.set(thread.id, whereabouts(thread, content, at));
    const next = this.looseThreads(name).find((other) => other.state === 'draft' && isSamePlace(this.linesOf(other), { side: 'new', start: at, count: text.length }));
    // A second comment on the same lines joins the first.
    if (next) next.comment = `${next.comment}\n\n${comment}`;
    else this.#state.threads.push(thread);
    this.#leaveOutIgnored();
    this.#changed();
    return true;
  }

  /** Like `saveDraft`, for the code alone. Written over the current code, it proposes nothing. */
  saveCode(
    blockId: string, code: string, threadId?: string, outside?: readonly OutsideChange[], version?: string,
  ): boolean {
    const block = this.findBlock(blockId);
    const draft =
      this.drafts.find((thread) => thread.id === threadId) ?? (block && this.draftOf(block));
    return this.saveDraft(
      blockId, { comment: draft?.comment ?? '', code, outside, version }, draft?.id ?? threadId,
    );
  }

  /** Changes a proposal needs elsewhere, while their line numbers still hold. */
  outsideOf(threadId: string): readonly OutsideChange[] {
    const thread = this.#thread(threadId);
    const block = thread && this.blockOf(thread);
    return thread?.outside && block?.newBlob === thread.origin.newBlob ? thread.outside : [];
  }

  /** Creates, updates or, once emptied, removes the draft about a whole file. */
  saveFileDraft(path: string, comment: string, threadId?: string): boolean {
    const drafts = this.fileThreads().filter((thread) => thread.state === 'draft');
    const existing =
      drafts.find((thread) => thread.id === threadId) ??
      drafts.find((thread) => thread.track.path === path);
    const file = this.findFile(path);
    if (!existing && !file) return false;
    if (comment.trim() === '') {
      if (existing) this.#remove(existing);
    } else if (existing) {
      existing.comment = comment;
    } else {
      const anchor = fileAnchor(file!);
      this.#state.threads.push({
        id: randomUUID(), state: 'draft', comment, origin: anchor, track: anchor,
      });
    }
    this.#changed();
    return true;
  }

  /** Returns what was deleted, for `restoreDraft`. */
  discard(threadId: string): Thread | undefined {
    const thread = this.#thread(threadId);
    if (!thread) return undefined;
    this.#remove(thread);
    this.#changed();
    return thread;
  }

  /** Deletes all drafts, the ones kept for later too, and returns them for `restoreDraft`. */
  discardAll(): Thread[] {
    const { drafts } = this;
    this.#state.threads = this.#state.threads.filter((thread) => !drafts.includes(thread));
    this.#changed();
    return drafts;
  }

  /** Brings a deleted comment back, unless another draft has been started in its place. */
  restoreDraft(thread: Thread): boolean {
    if (this.#thread(thread.id)) return false;
    this.#state.threads.push(thread);
    this.#locateThreads();
    const block = this.blockOf(thread);
    if (thread.state === 'draft' && this.#draftNextTo(thread)) {
      this.#remove(thread);
      return false;
    }
    // Its code was last looked for before it was deleted.
    if (!block && thread.track.kind !== 'file' && !this.#whereabouts.has(thread.id)) void this.refresh();
    if (block && !thread.own && thread.state === 'draft') this.#setApproved(block, false);
    this.#changed();
    return true;
  }

  /** The user has seen that the code changed and keeps the draft. */
  acknowledge(threadId: string): void {
    const thread = this.#thread(threadId);
    const block = thread && this.blockOf(thread);
    if (!thread || !block) return;
    this.#writeAnew(thread, block);
    this.#join(thread);
    this.#changed();
  }

  /** From now on the comment is about the block, or its lines, as they are now. */
  #writeAnew(thread: Thread, block: Block, origin = this.#anchor(block)): void {
    const lines = this.#linesNow(thread);
    thread.origin = origin;
    if (lines) thread.lines = lines;
    else delete thread.lines;
  }

  /** The lines of a comment with the code they have now; null when it is about all of the block. */
  #linesNow(thread: Thread): CommentedLines | null {
    const place = this.linesOf(thread);
    const block = this.blockOf(thread);
    if (!block) return thread.lines ? { ...thread.lines, start: place?.start ?? thread.lines.start } : null;
    return place && place.count > 0 ? linesFrom(block, place) : null;
  }

  #anchor(block: Block): Anchor {
    return decidedAnchor(block, this.findFile(block.path));
  }

  /** The draft about the same lines, block or file. */
  #draftNextTo(thread: Thread): Thread | undefined {
    const block = this.blockOf(thread);
    const nearby =
      thread.track.kind === 'file' ? this.fileThreads(thread.track.path)
      : block ? this.threadsOf(block)
      : [];
    return nearby.find((other) => other !== thread && other.state === 'draft' &&
      !other.lines === !thread.lines && isSamePlace(this.linesOf(other), this.linesOf(thread)));
  }

  /** One draft for each place: the older comment joins the one being written. False when there is none. */
  #join(thread: Thread): boolean {
    const draft = this.#draftNextTo(thread);
    if (!draft) return false;
    draft.comment = [thread.comment, draft.comment].filter(Boolean).join('\n\n');
    if (draft.code === undefined && thread.code !== undefined) {
      draft.code = thread.code;
      if (thread.outside) draft.outside = thread.outside;
    }
    delete draft.held;
    if (thread.earlier) draft.earlier = [...thread.earlier, ...(draft.earlier ?? [])];
    this.#remove(thread);
    return true;
  }

  resend(threadId: string): void {
    const thread = this.#thread(threadId);
    if (!thread || thread.state !== 'sent') return;
    const block = this.blockOf(thread);
    if (block) this.#writeAnew(thread, block);
    if (!this.#join(thread)) {
      thread.state = 'draft';
      if (block) {
        if (!this.isOwn(block)) this.#setApproved(block, false);
      }
    }
    this.#changed();
  }

  // --- Sending ---

  #outgoing(threads: readonly Thread[]): OutgoingComment[] {
    const order = new Map(allBlocks(this.snapshot).map((block, index) => [block.id, index]));
    const position = (thread: Thread) => {
      if (thread.track.kind !== 'file') return order.get(this.#places.get(thread.id) ?? '') ?? Infinity;
      // Before the comments on the blocks of the same file.
      const first = this.findFile(thread.track.path)?.blocks[0];
      return first ? order.get(first.id)! - 0.5 : Infinity;
    };
    // In a block, first what is about all of it, then from its first line to the last.
    const line = (thread: Thread) => (thread.lines ? this.linesOf(thread)?.start ?? thread.lines.start : 0);
    return [...threads]
      .sort((a, b) => (position(a) !== position(b) ? position(a) - position(b)
        : !this.#places.has(a.id) || a.track.kind === 'file' ? 0 : line(a) - line(b)))
      .map((thread) => {
        const block = this.blockOf(thread) ?? null;
        const own = thread.own === true && (!block || this.isOwn(block));
        const where = this.whereabouts(thread);
        // The same code may be on other lines by now.
        const { origin } = thread;
        const last = where?.start ? { ...origin, newStart: where.start - (thread.lines ? thread.lines.start - origin.newStart : 0) } : origin;
        const place = this.linesOf(thread);
        const now = place && place.count > 0 ? this.#linesNow(thread) : null;
        const lines = thread.lines ? { place: now && place, code: (now ?? thread.lines).code } : null;
        const earlier = [...(thread.earlier ?? []), ...this.#answeredNextTo(thread).flatMap((other) =>
          [...(other.earlier ?? []), other.comment.trim() || 'Use the code I proposed.'])];
        return { thread, block, own, where, earlier, lines, anchor: block ? this.#anchor(block) : thread.track.kind === 'file' ? thread.track : last };
      });
  }

  /** Requests about the same code that a new comment goes on with: the code changed, and there is still something to say. */
  #answeredNextTo(thread: Thread): Thread[] {
    return this.#nextTo(thread).filter((other) => other !== thread && other.state === 'sent' && !other.own && this.isTouched(other) &&
      (thread.state === 'sent' || this.continuedBy(other) === thread));
  }

  #nextTo(thread: Thread): Thread[] {
    const block = this.blockOf(thread);
    return thread.track.kind === 'file' ? this.fileThreads(thread.track.path) : block ? this.threadsOf(block) : [];
  }

  /** The draft that goes on with a request whose code has changed: on the same lines, or else on the whole block. */
  continuedBy(request: Thread): Thread | undefined {
    const drafts = this.#nextTo(request).filter(({ state }) => state === 'draft');
    const place = this.linesOf(request);
    const same = place && drafts.find((draft) => {
      const other = this.linesOf(draft);
      return other !== null && overlap(other, place);
    });
    return same || drafts.find((draft) => !draft.lines) || (request.lines ? undefined : drafts[0]);
  }

  get form(): MessageForm {
    return this.#state.form ?? DEFAULT_FORM;
  }

  get keepNote(): boolean {
    return this.#state.keepNote ?? false;
  }

  setForm(form: Partial<MessageForm>, keepNote = this.keepNote): void {
    this.#state.form = { ...this.form, ...form };
    this.#state.keepNote = keepNote;
    this.#changed();
  }

  /** Keeps a draft out of the next message, or puts it back in. */
  hold(threadId: string, held: boolean): void {
    const draft = this.drafts.find((thread) => thread.id === threadId);
    if (!draft) return;
    if (held) draft.held = true;
    else delete draft.held;
    this.#changed();
  }

  /** Changes the text of any draft, wherever it belongs. */
  editDraft(threadId: string, comment: string): void {
    const draft = this.drafts.find((thread) => thread.id === threadId);
    if (draft?.track.kind === 'file') this.saveFileDraft(draft.track.path, comment, threadId);
    else if (draft) this.saveComment('', comment, threadId);
  }

  /** All drafts, held ones included, in the order of the message. */
  outgoing(): OutgoingComment[] {
    return this.#outgoing(this.drafts);
  }

  /** What a message with these comments is made of. */
  #contents(comments: readonly OutgoingComment[]): Parameters<typeof messageParts> {
    const removed = this.#reverted.map(({ block }) => block);
    return [comments, this.snapshot, this.#approved, this.form, removed, this.ignored.map(({ path }) => path)];
  }

  preview(): string {
    return composeMessage(...this.#contents(this.#outgoing(this.leaving)));
  }

  /** The drafts kept for another message, written as they would be in it. */
  laterParts(): MessagePart[] {
    const held = this.drafts.filter((thread) => thread.held);
    return messageParts(this.#outgoing(held), this.snapshot, new Set(), { note: '', code: true, verified: false, reply: false })
      .filter(({ kind }) => kind !== 'intro');
  }

  /** What `preview` says, before it becomes text. */
  previewParts(): MessagePart[] {
    return messageParts(...this.#contents(this.#outgoing(this.leaving)));
  }

  get lastSent(): SentMessage | undefined {
    return this.#state.lastSent;
  }

  get canTakeBack(): boolean {
    return this.#takeBack !== null;
  }

  /** The last message was not used after all: its comments are drafts again. */
  takeBack(): void {
    this.#takeBack?.();
  }

  /**
   * Hands all drafts over in one message. Nothing changes state unless `deliver`
   * succeeds.
   * @param ignored what to do with earlier comments whose blocks did not change
   */
  async send(
    deliver: (message: string) => PromiseLike<void>,
    ignored?: 'resend' | 'drop',
  ): Promise<SendResult> {
    await this.refresh();
    if (this.error) throw new Error(this.error);
    const { form, leaving: drafts, unanswered } = this;
    if (drafts.length === 0 && form.note.trim() === '') return { kind: 'nothing' };
    if (unanswered.length > 0 && !ignored) return { kind: 'ignored', threads: unanswered };

    const leaving = ignored === 'resend' ? [...drafts, ...unanswered] : drafts;
    const outgoing = this.#outgoing(leaving);
    const message = composeMessage(...this.#contents(outgoing));
    const textOf = ({ comment, code, outside }: Thread) => JSON.stringify([comment, code, outside]);
    const written = new Map(leaving.map((thread) => [thread, textOf(thread)]));
    await deliver(message);

    const sent = new Set<Thread>();
    const before = new Map(leaving.map((thread) => [thread, { state: thread.state, origin: thread.origin, lines: thread.lines, number: thread.number, earlier: thread.earlier }]));
    // The numbers are those of the last message; an older one would name another comment.
    const numbers = new Map(this.#state.threads.filter((thread) => !before.has(thread)).map((thread) => [thread, thread.number]));
    for (const thread of numbers.keys()) delete thread.number;
    const passed = new Map<string, Seen>();
    const places = new Map(leaving.map((thread) => [thread, this.#linesNow(thread)]));
    for (const [index, { thread, anchor, block, earlier = [] }] of outgoing.entries()) {
      // Edited while the message was being delivered: that version did not leave.
      if (textOf(thread) !== written.get(thread)) continue;
      thread.state = 'sent';
      thread.origin = anchor;
      const lines = places.get(thread);
      if (lines) thread.lines = lines;
      else delete thread.lines;
      thread.number = index + 1;
      if (earlier.length > 0) thread.earlier = earlier;
      sent.add(thread);
      // The comment is now the last thing decided about the block.
      const seen = block && this.findBlock(block.id) ? this.#dropSeen(block) : undefined;
      if (seen) passed.set(block!.id, seen);
    }
    // History lasts one round, except for what would leave without ever coming back to be reviewed.
    const { unsettled } = this;
    const dropped = this.#state.threads.filter((thread) => thread.state === 'sent' && !sent.has(thread) && !unsettled.includes(thread));
    this.#state.threads = this.#state.threads.filter((thread) => !dropped.includes(thread));
    const { lastSent } = this.#state;
    this.#state.lastSent = { at: Date.now(), count: outgoing.length, text: message };
    // A note edited while the message was being delivered stays, like a comment.
    const cleared = !this.keepNote && this.form.note === form.note;
    if (cleared) this.#state.form = { ...this.form, note: '' };

    this.#takeBack = () => {
      this.#takeBack = null;
      if (lastSent) this.#state.lastSent = lastSent;
      else delete this.#state.lastSent;
      if (cleared && this.form.note === '') this.#state.form = { ...this.form, note: form.note };
      this.#state.threads.push(...dropped);
      for (const [thread, number] of numbers) if (number !== undefined) thread.number = number;
      this.#locateThreads();
      for (const thread of sent) {
        // Approved or dismissed since: that was decided later.
        if (!this.#state.threads.includes(thread) || thread.state !== 'sent') continue;
        const { state, origin, lines, number, earlier } = before.get(thread)!;
        if (state === 'draft' && this.#draftNextTo(thread)) {
          this.resend(thread.id);
          continue;
        }
        thread.state = state;
        thread.origin = origin;
        if (lines) thread.lines = lines;
        if (number === undefined) delete thread.number;
        else thread.number = number;
        if (earlier) thread.earlier = earlier;
        else delete thread.earlier;
        const block = this.blockOf(thread);
        const seen = block && passed.get(block.id);
        if (seen && !this.#approved.has(block.id) && !this.#seen.has(block.id)) this.#addSeen(block, seen);
      }
      this.#changed();
    };
    this.#changed();
    return { kind: 'sent', count: outgoing.length, message };
  }

  // --- Applying the user's own code ---

  /** Writes the draft's code into the file, only if the block is still the same. */
  async apply(threadId: string, onWritten?: (adopted: Adopted) => void): Promise<ApplyResult> {
    const thread = this.#thread(threadId);
    const code = thread?.code;
    if (!thread || code === undefined) return 'missing';
    await this.refresh();
    const block = this.blockOf(thread);
    if (this.error || !block || this.changedSince(thread)) return 'changed';
    if (!this.findFile(block.path)?.editable) return 'unsupported';

    const target = path.join(this.repository.root, block.path);
    if (!(await lstat(target)).isFile()) return 'unsupported';
    const content = (await readFile(target)).toString('latin1');
    const outside = thread.outside ?? [];
    // Line numbers away from the block only mean something in the same file.
    if (outside.length > 0 && thread.origin.newBlob !== block.newBlob) return 'changed';
    const updated = applyProposal(content, block, code, outside);
    if (updated === null) return 'changed';
    await writeFile(target, Buffer.from(updated, 'latin1'));

    const lines = code === '' ? [] : code.replace(/\r\n?/g, '\n').split('\n');
    const adopted = await this.adopt(block, lines, outside, thread.id);
    onWritten?.(adopted);
    return adopted.complete ? 'applied' : 'review';
  }

  /**
   * Takes over code the user has written into the file: what is entirely theirs
   * counts as verified, and the comment of the draft moves to the new block.
   */
  async adopt(
    before: Block,
    written: readonly string[],
    outside: readonly OutsideChange[],
    threadId?: string,
  ): Promise<Adopted> {
    const approved = this.#approved.has(before.id);
    const previous = this.ownOf(before);
    await this.refresh();
    // The list is still the one from before the code was written.
    const unread = this.error !== null;
    const { first, added, reversed } = placesAfter(before, written, outside);
    written.forEach((line, index) => added.set(first + index, line));
    const last = first + written.length - 1;
    const oldLast = before.oldStart + before.oldCount - 1;
    const deleted = written.length === 0;
    const touches = (block: Block) =>
      // Blocks of a new file are independent; a deleted one leaves nothing behind.
      !(before.inNewFile && deleted) &&
      block.newStart <= Math.max(first, last) &&
      block.newStart + Math.max(block.newCount, 1) > first - (deleted ? 1 : 0);

    let complete = !unread;
    let main: Block | null = null;
    for (const block of unread ? [] : this.findFile(before.path)?.blocks ?? []) {
      if (block.kind !== 'code') continue;
      const touching = touches(block);
      const own = block.lines.every((line) => {
        if (line.kind === 'context') return true;
        if (line.kind === 'removed') {
          return touching && line.oldNo! >= before.oldStart && line.oldNo! <= oldLast;
        }
        return added.get(line.newNo!) === line.text.replace(/\r$/, '');
      });
      if (touching) main ??= block;
      if (own) {
        this.#setApproved(block, true);
        this.#addOwn({ path: block.path, fingerprint: block.fingerprint });
      } else if (touching && this.status(block) !== 'ok') {
        complete = false;
      }
    }

    const own: OwnBlock = {
      path: before.path,
      fingerprint: main?.fingerprint ?? '',
      edit: {
        file: hashOf(await readFile(path.join(this.repository.root, before.path)).catch(() => Buffer.alloc(0))),
        start: main?.newStart ?? 0,
        change: { line: first, removed: written, added: currentCode(before).join('\n').replace(/\r$/, '').split('\n').slice(0, before.newCount) },
        outside: reversed,
        fingerprint: before.fingerprint,
        approved,
        ...(previous && { own: previous }),
      },
    };
    if (main && this.isOwn(main)) this.#addOwn(own);

    const thread = threadId === undefined ? undefined : this.#thread(threadId);
    if (thread) {
      delete thread.code;
      delete thread.outside;
      if (thread.comment.trim() === '') {
        this.#remove(thread);
      } else {
        thread.own = true;
        const anchor = main ? anchorOf(main) : {
          ...anchorOf(before), newStart: first, newCount: written.length, code: written, removed: [],
        };
        thread.origin = anchor;
        thread.track = anchor;
        if (main) this.#places.set(thread.id, main.id);
        else this.#places.delete(thread.id);
      }
    }
    this.#changed();
    return { complete, unread, block: main, own };
  }

  #addOwn(own: OwnBlock): void {
    this.#state.own = [
      ...(this.#state.own ?? []).filter((item) => item.path !== own.path || item.fingerprint !== own.fingerprint),
      own,
    ];
  }

  // --- Putting old code back ---

  canRevert(block: Block): boolean {
    const file = this.findFile(block.path);
    return file !== undefined && isRevertable(file, block);
  }

  /** Replaces the block in the file with its old code; `undoRevert` brings it back. */
  async revert(blockId: string): Promise<RevertResult> {
    await this.refresh();
    const block = this.findBlock(blockId);
    const file = block && this.findFile(block.path);
    if (this.error || !block || !file) return 'changed';
    if (!isRevertable(file, block)) return 'unsupported';
    const { base } = this.snapshot;
    const target = path.join(this.repository.root, block.path);
    const old = file.status === 'added' ? null
      : await readOldFile(this.repository.root, base, file.oldPath ?? file.path);
    if (file.status !== 'added' && !old) return 'unsupported';

    const threads = this.threadsOf(block);
    const own = this.ownOf(block);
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
        this.#shiftReverted(block.path, hashOf(bytes), done.file, result.swap.at, -growth(result.swap));
      }
    }
    return this.#takeOut(done);
  }

  /** Keeps what it takes to bring a change back that has just left the files. Its comments go with it. */
  async #takeOut(done: Reverted): Promise<'reverted'> {
    this.#state.reverted = [...(this.#state.reverted ?? []), done].slice(-MAX_REVERTED);
    this.#state.threads = this.#state.threads.filter((thread) => !done.threads.includes(thread));
    await this.refresh();
    return 'reverted';
  }

  /** Gives a rewritten file its old code back, all its parts together; `undoRevert` works for it too. */
  async revertFile(name: string): Promise<RevertResult> {
    await this.refresh();
    const file = this.findFile(name);
    if (this.error || !file?.rewritten) return 'changed';
    const parts = file.blocks.filter((block) => block.kind === 'code');
    if (!parts.every((block) => this.canRevert(block))) return 'unsupported';
    const target = path.join(this.repository.root, name);
    const old = await readOldFile(this.repository.root, this.snapshot.base, file.oldPath ?? name);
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
    const threads = file.blocks.flatMap((part) => this.threadsOf(part));
    return this.#takeOut({
      id: randomUUID(), base: this.snapshot.base, block: joined(file), threads, kind: 'lines', mode: info.mode & 0o777, file: hashOf(written),
      swap: { at: 0, now: content, undo: bytes.toString('latin1'), before: [], after: [] },
    });
  }

  /** Deletes a new file, all its parts together; `undoRevert` brings it back with its comments. */
  async deleteNewFile(name: string): Promise<RevertResult> {
    await this.refresh();
    const file = this.findFile(name);
    if (this.error || file?.status !== 'added' || !isOnePiece(file)) return 'changed';
    if (!file.blocks.some((block) => this.canRevert(block))) return 'unsupported';
    const target = path.join(this.repository.root, name);
    const info = await lstat(target).catch(() => null);
    if (!info?.isFile()) return 'changed';
    const bytes = await readFile(target);
    const block = joined(file);
    // Written to since it was read: this version was never seen.
    if (revertBlock(bytes.toString('latin1'), block, '')?.content !== '') return 'changed';
    await unlink(target);
    const threads = file.blocks.flatMap((part) => this.threadsOf(part));
    return this.#takeOut({
      id: randomUUID(), base: this.snapshot.base, block, threads, kind: 'deleted', mode: info.mode & 0o777, file: '',
      swap: { at: 0, now: '', undo: bytes.toString('latin1'), before: [], after: [] },
    });
  }

  /** Puts the reverted block back into the file, with its comments, to be read again. */
  async undoRevert(id: string): Promise<'restored' | 'changed'> {
    await this.refresh();
    const record = this.#state.reverted?.find((item) => item.id === id);
    if (this.error || !record || !this.#reverted.some((item) => item.id === id)) return 'changed';
    const { block, swap, mode } = record;
    const target = path.join(this.repository.root, block.path);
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
        this.#shiftReverted(block.path, hashOf(bytes), hashOf(content), at, growth(swap));
      }
    }
    this.#state.reverted = this.#state.reverted!.filter((item) => item !== record);
    const known = new Set(this.#state.threads.map((thread) => thread.id));
    this.#state.threads.push(...record.threads.filter((thread) => !known.has(thread.id)));
    await this.refresh();
    if (record.own && this.findFile(block.path)?.blocks.some(({ fingerprint }) => fingerprint === block.fingerprint)) {
      this.#addOwn(record.own);
      this.#changed();
    }
    return 'restored';
  }

  /** Keeps the places of the other reverted blocks right after Racoon itself changes their file. */
  #shiftReverted(path: string, before: string, after: string, at: number, by: number): void {
    for (const item of this.#state.reverted ?? []) {
      if (item.kind !== 'lines' || item.block.path !== path || item.file !== before) continue;
      item.file = after;
      if (item.swap.at > at) item.swap = { ...item.swap, at: item.swap.at + by };
    }
  }

  /** The reverted blocks that can still be brought back. */
  async #findReverted(current: string): Promise<RevertedBlock[]> {
    const items = (this.#state.reverted ?? []).filter(({ base }) => base === current);
    const files = new Map<string, Promise<Buffer | null>>();
    const found: RevertedBlock[] = [];
    for (const { id, block, kind, swap, file, own } of items) {
      const target = path.join(this.repository.root, block.path);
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

  /** Puts back the code from before the user's edit, unless it was changed since. */
  async undoEdit({ path: name, fingerprint, edit }: OwnBlock): Promise<UndoResult> {
    if (!edit) return 'changed';
    await this.refresh();
    const target = path.join(this.repository.root, name);
    const bytes = await readFile(target).catch(() => null);
    if (this.error || !bytes || !(await lstat(target)).isFile()) return 'changed';
    const same = hashOf(bytes) === edit.file;
    let shift = 0;
    if (!same) {
      // The file is another one, so only the block itself can be found again.
      const blocks = this.findFile(name)?.blocks.filter((block) => block.fingerprint === fingerprint) ?? [];
      if (blocks.length !== 1) return 'changed';
      shift = blocks[0]!.newStart - edit.start;
    }
    const change = { ...edit.change, line: edit.change.line + shift };
    const content = applyChanges(bytes.toString('latin1'), same ? [change, ...edit.outside] : [change]);
    if (content === null) return 'changed';
    const comments = this.#state.threads.filter((thread) =>
      thread.state === 'draft' && thread.own && this.blockOf(thread)?.fingerprint === fingerprint && thread.track.path === name);
    await writeFile(target, Buffer.from(content, 'latin1'));
    await this.refresh();

    const restored = this.findFile(name)?.blocks
      .filter((block) => block.fingerprint === edit.fingerprint)
      .sort((a, b) => Math.abs(a.newStart - change.line) - Math.abs(b.newStart - change.line))[0];
    if (restored) {
      if (edit.own) this.#addOwn(edit.own);
      this.#setApproved(restored, edit.approved && comments.length === 0);
    }
    for (const thread of comments) {
      if (!edit.own) delete thread.own;
      if (!restored) continue;
      this.#places.set(thread.id, restored.id);
      this.#writeAnew(thread, restored, anchorOf(restored));
      thread.track = thread.origin;
    }
    this.#changed();
    return same || edit.outside.length === 0 ? 'restored' : 'partly';
  }
}

function hashOf(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
