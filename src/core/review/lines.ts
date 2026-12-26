import { compareLines } from '../edits/proposal.ts';
import {
  type Anchor, type Block, type CommentedLines, currentCode, type DiffLine, type FileChange, type LineRange,
} from '../types.ts';

/** Where the lines of a comment are now. */
export interface LinesNow extends LineRange {
  /** They, or what is right next to them, are no longer as they were. */
  readonly changed: boolean;
}

const strip = (line: string) => line.replace(/\r$/, '');

/** The lines of a block, with their code; null when some of them are not in it. */
export function linesFrom(block: Block, { side, start, count }: LineRange): CommentedLines | null {
  const other = side === 'new' ? 'removed' : 'added';
  const found = block.lines.filter((line) => {
    const number = side === 'new' ? line.newNo : line.oldNo;
    // In the old version, only what was deleted: all the rest is still there, with a number of its own.
    return line.kind !== other && (side === 'new' || line.kind === 'removed') && number !== undefined && number >= start && number < start + count;
  });
  return count > 0 && found.length === count ? { side, start, code: found.map(({ text }) => text) } : null;
}

/** The place of these lines in others, the closest to where they were; both are counted from 1. */
function placeIn(lines: readonly { readonly text: string; readonly number: number }[], wanted: readonly string[], near: number): number | null {
  let best: number | null = null;
  for (let at = 0; at + wanted.length <= lines.length; at++) {
    const { number } = lines[at]!;
    const fits = wanted.every((text, offset) => strip(lines[at + offset]!.text) === strip(text) && lines[at + offset]!.number === number + offset);
    if (fits && (best === null || Math.abs(number - near) < Math.abs(best - near))) best = number;
  }
  return best;
}

/** What two versions have in common, with the numbers of the lines in each. */
function stepsBetween(origin: Anchor, block: Block): readonly DiffLine[] {
  // For lines that had no block, the old version of the block is the one they were in.
  if (origin.kind === 'lines') return block.lines;
  return compareLines(origin.code.map(strip), currentCode(block).map(strip)).map(({ kind, text, oldNo, newNo }) => ({
    kind, text,
    ...(oldNo !== undefined && { oldNo: oldNo + origin.newStart - 1 }),
    ...(newNo !== undefined && { newNo: newNo + block.newStart - 1 }),
  }));
}

/**
 * Finds the lines of a comment in its block as it is now. Null when nothing tells where they
 * went: the comment is then about the whole block.
 * @param origin the block as it was when `lines` were taken from it
 */
export function followLines(lines: CommentedLines, origin: Anchor, block: Block): LinesNow | null {
  const { side, start, code: { length: count } } = lines;
  if (origin.fingerprint === block.fingerprint) {
    const shift = side === 'new' ? block.newStart - origin.newStart : block.oldStart - origin.oldStart;
    return { side, start: start + shift, count, changed: false };
  }
  if (side === 'old') {
    const removed = block.lines.filter(({ kind }) => kind === 'removed').map(({ text, oldNo }) => ({ text, number: oldNo! }));
    const at = placeIn(removed, lines.code, start);
    return at === null ? null : { side, start: at, count, changed: false };
  }
  if (origin.kind === 'lines' && origin.oldBlob !== block.oldBlob) {
    const current = block.lines.filter(({ kind }) => kind !== 'removed').map(({ text, newNo }) => ({ text, number: newNo! }));
    const at = placeIn(current, lines.code, start);
    return at === null ? null : { side, start: at, count, changed: false };
  }
  // Lines that had no block are looked for in the old version, where there may be deleted ones between them.
  const [first, span] = origin.kind === 'lines' ? [origin.oldStart, origin.oldCount] : [start, count];
  const same = stepsBetween(origin, block).filter(({ kind }) => kind === 'context');
  if (same.length === 0) return null;
  const kept = same.filter(({ oldNo }) => oldNo! >= first && oldNo! < first + span);
  const above = same.findLast(({ oldNo }) => oldNo! < first)?.newNo ?? block.newStart - 1;
  const below = same.find(({ oldNo }) => oldNo! >= first + span)?.newNo ?? block.newStart + block.newCount;
  const room = below - above - 1;
  const top = kept[0]?.newNo;
  if (top !== undefined && kept.length === count && kept.at(-1)!.newNo === top + count - 1) {
    return { side, start: top, count, changed: room !== count };
  }
  // So much new code is no longer about these lines.
  if (room > 3 * count + 10) return null;
  return { side, start: room === 0 ? above : above + 1, count: room, changed: true };
}

type Rows = readonly [start: number, count: number];
/** Lines that are only added or only deleted come after line `start` of the other version. */
const lastOf = ([start, count]: Rows) => (count === 0 ? start : start + count - 1);

/** The number that an unchanged line of one version has in the other. */
export function lineInOther({ blocks }: FileChange, line: number, from: LineRange['side']): number {
  return blocks.filter(({ kind }) => kind === 'code').reduce((number, { oldStart, oldCount, newStart, newCount }) => {
    const [here, there]: [Rows, Rows] = from === 'new' ? [[newStart, newCount], [oldStart, oldCount]] : [[oldStart, oldCount], [newStart, newCount]];
    return lastOf(here) < line ? number + there[1] - here[1] : number;
  }, line);
}

/** Where some unchanged lines are in the old version, from the first to the last. */
export function oldRows(file: FileChange, start: number, count: number): { oldStart: number; oldCount: number } {
  const oldStart = lineInOther(file, start, 'new');
  return { oldStart, oldCount: lineInOther(file, start + count - 1, 'new') - oldStart + 1 };
}

/** The block that has some of these lines of the current version, or none when they did not change. Deleted code has none. */
export function blockOn({ blocks }: FileChange, start: number, count: number): Block | null {
  return blocks.find((block) => block.kind === 'code' && block.newCount > 0 && start < block.newStart + block.newCount && block.newStart < start + count) ?? null;
}

/** The block that lines without one have got since, in the same comparison. */
export function blockOverLines({ oldBlob, oldStart, oldCount, code }: Anchor, file: FileChange | undefined): Block | null {
  if (!file || file.oldBlob !== oldBlob) return null;
  const isBetween = (block: Block) => block.kind === 'code' && block.newCount === 0 &&
    oldStart < block.oldStart && block.oldStart + block.oldCount < oldStart + oldCount;
  // What was already deleted between them when they were commented on is no change to them.
  const deleted = file.blocks.filter(isBetween).reduce((sum, block) => sum + block.oldCount, 0);
  const isKnown = deleted === oldCount - code.length;
  return file.blocks.find((block) => block.kind === 'code' && !(isKnown && isBetween(block)) && (block.oldCount === 0
    ? oldStart <= block.oldStart && block.oldStart < oldStart + oldCount - 1
    : oldStart < block.oldStart + block.oldCount && block.oldStart < oldStart + oldCount)) ?? null;
}

/** The same lines and the same version. */
export function isSamePlace(a: LineRange | null, b: LineRange | null): boolean {
  return a === b || (a !== null && b !== null && a.side === b.side && a.start === b.start && a.count === b.count);
}

export function overlap(a: LineRange, b: LineRange): boolean {
  return a.side === b.side && a.start < b.start + Math.max(b.count, 1) && b.start < a.start + Math.max(a.count, 1);
}
