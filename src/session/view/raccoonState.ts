import { allBlocks, type Block } from '../../core/types.ts';
import type { RaccoonRest } from '../../shared/protocol.ts';
import type { RefreshStep, ReviewSession } from '../session.ts';
import type { Scope } from '../store.ts';
import { amountOf, finishedText, plural } from './words.ts';

/** What Racoon is doing, the way the raccoon would say it. The numbers are never a joke. */
export function stepText(step: RefreshStep | null): string {
  if (step?.kind === 'files') return `Sniffing ${plural(step.count, 'file')}…`;
  if (step?.kind === 'approvals') return 'Washing what you already checked…';
  return 'Rummaging through your diff…';
}

/** What is said when nothing is left to do; null while something is. */
export function restOf(session: ReviewSession): RaccoonRest | null {
  if (session.error) return null;
  const later = 'New changes show up here on their own.';
  if (session.progress().total > 0) {
    return finishedText(session)?.startsWith('✓ Everything') ? { text: 'All clean. The raccoon can nap.', detail: later, action: null } : null;
  }
  return session.scope.kind === 'since'
    ? { text: 'Nothing has changed since the commit you chose.', detail: later, action: 'Review From…' }
    : { text: 'Nothing to review. The raccoon can nap.', detail: `${later} Already committed? Choose where the review starts from.`, action: 'Review Recent Commits' };
}

const NOTHING_NEW = 'Nothing new in the bin.';

/** Notices what a refresh brought. */
export class Nose {
  #snapshot: ReviewSession['snapshot'] | null = null;
  #scope: Scope | null = null;
  /** Everything seen since the starting point was chosen: what comes back, as with Undo, is not news. */
  #known = new Set<string>();
  #left = 0;

  /** What to say about the changes that were not there before; null when there is nothing worth it. */
  sniff(session: ReviewSession, asked: boolean): string | null {
    if (!session.loaded || session.error) return null;
    const { done, total } = session.progress();
    const before = this.#left;
    this.#left = total - done;
    const first = this.#scope !== session.scope;
    if (session.snapshot === this.#snapshot && !asked) return null;
    if (first) this.#known = new Set();
    this.#snapshot = session.snapshot;
    this.#scope = session.scope;

    const keyOf = (block: Block) => `${block.path}\0${block.fingerprint}`;
    const all = allBlocks(session.snapshot);
    const fresh = all.filter((block) => !this.#known.has(keyOf(block)) && session.status(block) !== 'ok');
    for (const block of all) this.#known.add(keyOf(block));

    if (this.#left === 0) return asked && !first ? NOTHING_NEW : null;
    const still = done > 0 ? ` ${done} still Ok.` : '';
    if (first) return `Found ${amountOf(session, all.filter((block) => session.status(block) !== 'ok'))} to review.${still}`;
    if (fresh.length === 0) return asked ? NOTHING_NEW : null;
    // Without being asked, only for more work: not for each save of a block that waits anyway.
    if (!asked && this.#left <= before) return null;
    return `Found ${amountOf(session, fresh).replace(' ', ' fresh ')}.${still}`;
  }
}

