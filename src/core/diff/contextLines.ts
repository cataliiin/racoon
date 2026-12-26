import type { Block, DiffLine } from '../types.ts';

/** Context lines that Git puts around a change. Blocks are recognized with these, whatever is shown. */
export const CONTEXT_LINES = 3;

/**
 * Lines to show around the changes of a block. Only for display: the block stays the same.
 * The extra lines come from the old version, which cannot change while it is being read,
 * and stop where another block starts, or where the function or class of the block does.
 */
export function contextAround(
  block: Block,
  blocks: readonly Block[],
  oldLines: readonly string[],
  count: number,
): { above: DiffLine[]; lines: readonly DiffLine[]; below: DiffLine[] } {
  const { lines } = block;
  const first = lines.findIndex((line) => line.kind !== 'context');
  // A block of a new file has no unchanged lines around it, only other blocks. A function is shown whole.
  if (first === -1 || block.inNewFile || block.isFunction) return { above: [], lines, below: [] };
  const last = lines.findLastIndex((line) => line.kind !== 'context');
  const { above: room = Infinity, comment = 0, below = Infinity } = block.frame ?? {};
  // Where the function starts, all of its comment is there too.
  const isStartShown = count > 0 && room + first - comment <= count;
  const wanted = isStartShown ? room + first : count;
  const shown = lines.slice(Math.max(0, first - wanted), last + 1 + count);

  // Line numbers in the old version, counted from 1. Git names the line before when there are none.
  const startOf = ({ oldStart, oldCount }: Block) => (oldCount === 0 ? oldStart + 1 : oldStart);
  const start = startOf(block);
  const end = start + block.oldCount;
  const others = blocks.filter((other) => other !== block && other.kind === 'code');
  const floor = Math.max(1, ...others.map((other) => startOf(other) + other.oldCount).filter((line) => line <= start));
  const ceiling = Math.min(oldLines.length + 1, ...others.map(startOf).filter((line) => line >= end));
  const newStart = block.newCount === 0 ? block.newStart + 1 : block.newStart;
  const shiftAbove = newStart - start;
  const shiftBelow = newStart + block.newCount - end;
  const take = (from: number, to: number, shift: number): DiffLine[] =>
    Array.from({ length: Math.max(0, to - from) }, (_, index) => {
      const oldNo = from + index;
      return { kind: 'context', text: oldLines[oldNo - 1]!.replace(/\r$/, ''), oldNo, newNo: oldNo + shift };
    });
  return {
    above: take(Math.max(floor, start - Math.min(wanted - first, room)), start, shiftAbove),
    lines: shown,
    below: take(end, Math.min(ceiling, end + Math.min(count - (lines.length - 1 - last), below)), shiftBelow),
  };
}
