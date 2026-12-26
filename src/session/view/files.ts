import type { BlockStatus } from '../../core/types.ts';
import type { ReviewSession } from '../session.ts';
import { amountOf } from './words.ts';
import type { FilterView } from '../../shared/protocol.ts';

/** Paths shown in the list: changed files, then those with comments or reverted blocks only. */
export function listedPaths(session: ReviewSession): string[] {
  const changed = session.snapshot.files.map((file) => file.path);
  const commented = [...session.fileThreads(), ...session.looseThreads()].map((thread) => thread.track.path);
  const reverted = session.reverted().map(({ block }) => block.path);
  return [...new Set([...changed, ...commented, ...reverted])];
}

/** What the filter does to the list; null when there is none. */
export function filterView(session: ReviewSession): FilterView | null {
  if (session.filter.size === 0) return null;
  const left = (paths: readonly string[]) => session.filterOk(paths.flatMap((path) => session.findFile(path)?.blocks ?? []), false);
  const paths = listedPaths(session);
  const hidden = left(paths.filter((path) => !session.isShown(path)));
  return {
    label: session.categories.filter(({ id }) => session.filter.has(id)).map(({ name }) => name).join(' + '),
    left: session.progress(left(paths.filter((path) => session.isShown(path)))).total,
    hidden: hidden.length > 0 ? amountOf(session, hidden) : null,
  };
}

/** Something in the file waits for the user. */
export function isOpen(session: ReviewSession, path: string): boolean {
  const blocks = session.findFile(path)?.blocks ?? [];
  return blocks.some((block) => session.status(block) !== 'ok') ||
    // Without a block to read there may still be a comment to send or to look at.
    (blocks.length === 0 && session.reverted(path).length === 0) ||
    session.looseThreads(path).length > 0 ||
    session.fileThreads(path).some((thread) => thread.state === 'draft');
}

/** What an open file waits for, in one word: code to read counts more than comments to send, and those more than sent ones. */
export function fileStatus(session: ReviewSession, path: string): BlockStatus {
  const found = new Set<BlockStatus>([
    ...(session.findFile(path)?.blocks ?? []).map((block) => session.status(block)),
    ...[...session.looseThreads(path), ...session.fileThreads(path)].map((thread) => thread.state),
  ]);
  return (['needs_review', 'draft', 'sent'] as const).find((status) => found.has(status)) ?? 'needs_review';
}

/** The files shown that come before or after one, the nearest first. */
export function filesNextTo(session: ReviewSession, path: string | null, by: 1 | -1): string[] {
  const paths = listedPaths(session);
  const index = paths.indexOf(path ?? '');
  const others = by === 1 ? paths.slice(index + 1) : paths.slice(0, Math.max(index, 0)).reverse();
  // From a file the filter hides, either way leads to those it shows.
  if (path !== null && !session.isShown(path)) others.push(...(by === 1 ? paths : paths.toReversed()));
  return others.filter((other) => session.isShown(other));
}

/** The file before or after this one, and the block to start from. Files where all is OK count only if asked for. */
export function fileNextTo(
  session: ReviewSession, path: string | null, by: 1 | -1, withOk: boolean,
): { path: string; blockId?: string } | null {
  const next = filesNextTo(session, path, by).find((other) => withOk || isOpen(session, other));
  if (next === undefined) return null;
  const file = session.findFile(next);
  const blocks = file ? session.stopsIn(file, withOk) : [];
  const block = by === 1 ? blocks[0] : blocks.at(-1);
  return { path: next, ...(block && { blockId: block.id }) };
}
