import { allBlocks, type Block } from '../../core/types.ts';
import type { RaccoonRest, RaccoonStep } from '../../shared/protocol.ts';
import type { RefreshStep, ReviewSession } from '../session.ts';
import type { Scope } from '../store.ts';
import { plural } from '../../core/util/plural.ts';
import { amountOf, finishedText, titleOf } from './words.ts';

/** More names than this cannot be read in passing. */
const MAX_NAMES = 40;

/** Each refresh is told in other words. */
const WORDS = {
  compare: ['Rummaging through your diff…', 'Tipping over the bin…', 'Following the agent’s footprints…'],
  files: ['Sniffing # …', 'Turning # upside down…', 'Poking # with a stick…'],
  blocks: ['Digging out what changed…', 'Sorting the shiny bits…', 'Untangling the functions…'],
  approvals: ['Washing what you already checked…', 'Making sure nobody touched your Oks…', 'Polishing your Oks…'],
} as const;

function some(names: readonly string[]): string[] {
  const unique = [...new Set(names)];
  const step = Math.max(1, unique.length / MAX_NAMES);
  return Array.from({ length: Math.min(unique.length, MAX_NAMES) }, (_, index) => unique[Math.floor(index * step)]!);
}

/** What a refresh did, the way the raccoon would say it. Names and numbers are never a joke. */
export function stepView(step: RefreshStep, turn = 0): RaccoonStep {
  const { kind } = step;
  const words = WORDS[kind][turn % WORDS[kind].length]!;
  switch (step.kind) {
    case 'compare': {
      const from = step.base ? `Compared with commit ${step.base.slice(0, 7)}` : 'Compared with Git';
      return { kind, text: words, details: step.base ? [`Comparing with commit ${step.base.slice(0, 7)}`] : [], done: from };
    }
    case 'files': {
      const { files } = step.snapshot;
      const count = plural(files.length, 'file');
      return { kind, text: words.replace('# …', `${count}…`).replace('#', count), details: some(files.map((file) => file.path)), done: `Read ${count}` };
    }
    case 'blocks': return { kind, text: words, details: some(allBlocks(step.snapshot).map(titleOf)), done: 'Found what changed in each' };
    case 'approvals': return { kind, text: words, details: ['Comparing them with the code as it is now'], done: 'Checked your Oks' };
  }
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

export const NOTHING_NEW = 'Nothing new in the bin.';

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

