import { plainLine } from './applyCode.ts';
import { type Block, currentCode, type FileChange } from '../types.ts';

/**
 * Lines that were replaced in a file, and what it takes to replace them back.
 * Texts are latin1, one character per byte, with their line endings.
 */
export interface Swap {
  /** The first line, from 0. */
  readonly at: number;
  /** What is in the file now. */
  readonly now: string;
  /** What was there before. */
  readonly undo: string;
  /** The lines around, to find the place again after other changes in the file. */
  readonly before: readonly string[];
  readonly after: readonly string[];
}

const AROUND = 3;

function linesOf(content: string): string[] {
  return content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function same(lines: readonly string[], expected: readonly string[]): boolean {
  return lines.length === expected.length && lines.every((line, index) => line === expected[index]);
}

/** Whether the old code of the block can be put back safely. */
export function isRevertable(file: FileChange, block: Block): boolean {
  if (block.kind !== 'code' || block.newStart < 0 || block.isBound) return false;
  // A deleted file comes back whole or not at all.
  return file.status === 'deleted' ? file.blocks.length === 1 : file.editable;
}

/**
 * Puts the old lines of a block back and leaves every other byte untouched.
 * @param old the old version of the whole file, as a checkout would write it
 * @returns null when the file no longer holds the block
 */
export function revertBlock(content: string, block: Block, old: string): { content: string; swap: Swap } | null {
  const pieces = linesOf(content);
  let at = block.newCount === 0 ? block.newStart : block.newStart - 1;
  const current = pieces.slice(at, at + block.newCount);
  const oldAt = block.oldCount === 0 ? 0 : block.oldStart - 1;
  let restored = linesOf(old).slice(oldAt, oldAt + block.oldCount);
  const holds = (lines: readonly string[], expected: readonly string[]) =>
    lines.length === expected.length && lines.every((line, index) => plainLine(line) === expected[index]!.replace(/\r$/, '').replace(/^\ufeff/, ''));
  if (at > pieces.length || !holds(current, currentCode(block))) return null;
  if (!holds(restored, block.lines.filter((line) => line.kind !== 'added').map((line) => line.text))) return null;

  const eol = pieces.filter((piece) => piece.endsWith('\r\n')).length * 2 > pieces.length ? '\r\n' : '\n';
  // Without line endings in the diff, Git takes both kinds for the same: keep the ones in the file.
  if (pieces.length > 0 && !block.lines.some((line) => line.text.endsWith('\r'))) {
    restored = restored.map((line) => line.replace(/\r?\n$/, eol));
  }
  const follows = at + current.length < pieces.length;
  if (follows && restored.length > 0 && !restored.at(-1)!.endsWith('\n')) restored.push(`${restored.pop()!}${eol}`);
  const previous = pieces[at - 1];
  if (previous !== undefined && restored.length > 0 && !previous.endsWith('\n')) {
    at -= 1;
    current.unshift(previous);
    restored.unshift(previous + eol);
  }
  const end = at + current.length;
  const swap: Swap = {
    at,
    now: restored.join(''),
    undo: current.join(''),
    before: pieces.slice(Math.max(0, at - AROUND), at),
    after: pieces.slice(end, end + AROUND),
  };
  return { content: [...pieces.slice(0, at), ...restored, ...pieces.slice(end)].join(''), swap };
}

/**
 * The line where a swap is now, from 0, or null when it is gone or could be in several places.
 * @param unchanged the file is exactly as it was when `swap.at` was right
 */
export function findSwap(content: string, swap: Swap, unchanged = false): number | null {
  const pieces = linesOf(content);
  const now = linesOf(swap.now);
  if (unchanged) return same(pieces.slice(swap.at, swap.at + now.length), now) ? swap.at : null;
  const { before, after } = swap;
  let found: number | null = null;
  for (let at = before.length; at + now.length + after.length <= pieces.length; at++) {
    const end = at + now.length;
    // With nothing left of the block, fewer lines around mean the start or the end of the file.
    if (now.length === 0 && before.length < AROUND && at !== before.length) break;
    if (now.length === 0 && after.length < AROUND && end + after.length !== pieces.length) continue;
    if (!same(pieces.slice(at - before.length, at), before)) continue;
    if (!same(pieces.slice(at, end), now) || !same(pieces.slice(end, end + after.length), after)) continue;
    if (found !== null) return null;
    found = at;
  }
  return found;
}

/** Puts back what a swap replaced, at the line given by `findSwap`. */
export function undoSwap(content: string, { now, undo }: Swap, at: number): string {
  const pieces = linesOf(content);
  return pieces.slice(0, at).join('') + undo + pieces.slice(at + linesOf(now).length).join('');
}

/** How many lines the file gains when a swap is undone. */
export function growth({ now, undo }: Swap): number {
  return linesOf(undo).length - linesOf(now).length;
}
