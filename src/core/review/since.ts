import { isCell } from '../formats/notebook.ts';
import { compareLines } from '../edits/proposal.ts';
import { type Anchor, anchorOf, type Block, currentCode, type DiffLine, type FileChange } from '../types.ts';

/** Lines of the old file, counted from 0; the second number is the first line that is not included. */
type OldRange = readonly [from: number, to: number];

function oldRange({ oldStart, oldCount }: Pick<Anchor, 'oldStart' | 'oldCount'>): OldRange {
  // Lines that are only added come after line `oldStart`.
  return oldCount === 0 ? [oldStart, oldStart] : [oldStart - 1, oldStart - 1 + oldCount];
}

/** How far the old code around a block is still untouched: up to the blocks next to it. */
function untouchedAround(block: Block, file: FileChange): OldRange {
  const [from, to] = oldRange(block);
  let [first, last] = [0, Number.MAX_SAFE_INTEGER];
  for (const other of file.blocks) {
    if (other.id === block.id || other.kind !== 'code') continue;
    const [start, end] = oldRange(other);
    if (end <= from) first = Math.max(first, end);
    else if (start >= to) last = Math.min(last, start);
    else return [from, to];
  }
  return [first, last];
}

/** The block as it is at the moment of a decision, with what it takes to compare it later. */
export function decidedAnchor(block: Block, file: FileChange | undefined): Anchor {
  const anchor = anchorOf(block);
  return file && block.kind === 'code' && !block.inNewFile ? { ...anchor, untouched: untouchedAround(block, file) } : anchor;
}

/** Lines `newNo` are those of the file now; `oldNo` counts in `before`. */
export interface Since {
  readonly before: readonly string[];
  readonly lines: readonly DiffLine[];
}

/**
 * What changed in a block since it looked like `from`. Null when there is any doubt that the
 * two cover the same piece of the file: the whole change is then the only honest answer.
 * @param old the lines of the old version of the file
 */
export function linesSince(from: Anchor, block: Block, file: FileChange, old: readonly string[]): Since | null {
  if (from.kind !== 'code' || block.kind !== 'code' || from.inNewFile !== block.inNewFile || isCell(block)) return null;
  const now = currentCode(block);
  const first = block.newCount === 0 ? block.newStart + 1 : block.newStart;
  let before: readonly string[];
  let after: readonly string[];
  let start = first;
  if (block.inNewFile) {
    // Without an old version, only the name tells that it is the same section.
    const named = file.blocks.filter(({ label }) => label !== null && label === from.label);
    if (named.length !== 1 || named[0]!.id !== block.id) return null;
    [before, after] = [from.code, now];
  } else {
    if (from.oldBlob === '' || from.oldBlob !== block.oldBlob) return null;
    const [was, is] = [oldRange(from), oldRange(block)];
    const [top, bottom] = [Math.min(was[0], is[0]), Math.max(was[1], is[1])];
    const covers = ([start, end]: OldRange) => start <= top && end >= bottom;
    if (!covers(was) && !covers(from.untouched ?? was)) return null;
    if (!covers(is) && !covers(untouchedAround(block, file))) return null;
    if (bottom > old.length) return null;
    // Where one of them does not reach, the file still had its old lines.
    before = [...old.slice(top, was[0]), ...from.code, ...old.slice(was[1], bottom)];
    after = [...old.slice(top, is[0]), ...now, ...old.slice(is[1], bottom)];
    start = first - (is[0] - top);
  }
  const lines = compareLines(before, after);
  if (lines.every(({ kind }) => kind === 'context')) return null;
  return { before, lines: lines.map((line) => (line.newNo === undefined ? line : { ...line, newNo: line.newNo + start - 1 })) };
}
