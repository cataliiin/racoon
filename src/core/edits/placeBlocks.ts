import { type Block, contextOf, currentCode } from '../types.ts';

export interface PlacedBlock {
  readonly block: Block;
  /** First line in the document, counted from 0. With no lines, the one that follows the deletion. */
  readonly start: number;
  /** Zero when nothing of the block is left in the current version. */
  readonly count: number;
}

const plain = (line: string) => line.replace(/^\ufeff/, '').replace(/\r$/, '');

/** Whether these are the lines the blocks were read from. */
export function areInPlace(blocks: readonly Block[], lines: readonly string[]): boolean {
  return blocks.every((block) => block.kind !== 'code' ||
    currentCode(block).every((line, index) => plain(lines[block.newStart - 1 + index] ?? '') === plain(line)));
}

/**
 * The part of a block from its first changed line to the last. A deletion has none: it starts at the
 * line that follows it, or at the last one of the block, so that the block can be found there.
 */
export function changedPart({ block, start, count }: PlacedBlock): Omit<PlacedBlock, 'block'> {
  const [above, below] = contextOf(block);
  return { start: start + Math.min(above, Math.max(count - 1, 0)), count: count - above - below };
}

const MAX_CANDIDATES = 8;

/** The row in the file where a block starts, or where its lines were. */
export function firstRow({ newStart, newCount }: Pick<Block, 'newStart' | 'newCount'>): number {
  return newCount === 0 ? newStart : newStart - 1;
}

/**
 * Finds the blocks in a document that may have unsaved edits. A block whose text is
 * no longer there is left out: it must not be approved for something else.
 */
export function placeBlocks(blocks: readonly Block[], lines: readonly string[]): PlacedBlock[] {
  const text = lines.map(plain);
  const ordered = blocks
    .filter((block) => block.kind === 'code')
    .sort((a, b) => a.newStart - b.newStart)
    .map((block) => ({ block, code: currentCode(block).map(plain), expected: firstRow(block) }));
  const matches = (code: readonly string[], start: number) =>
    start >= 0 && start + code.length <= text.length && code.every((line, index) => text[start + index] === line);
  if (ordered.every(({ code, expected }) => matches(code, expected))) {
    return ordered.map(({ block, code, expected }) => ({ block, start: expected, count: code.length }));
  }

  // Equal blocks can be mistaken for each other, so all are placed together: as many
  // as possible, in order, as close as possible to where they were.
  interface Choice { placed: PlacedBlock; total: number; distance: number; previous: Choice | null }
  const better = (a: Choice, b: Choice | null) =>
    !b || a.total > b.total || (a.total === b.total && a.distance < b.distance);
  const choices: Choice[] = [];
  let best: Choice | null = null;
  for (const { block, code, expected } of ordered.filter(({ code }) => code.length > 0)) {
    const starts: number[] = [];
    for (let start = 0; start + code.length <= text.length; start++) if (matches(code, start)) starts.push(start);
    starts.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected));
    starts.length = Math.min(starts.length, MAX_CANDIDATES);
    const added = starts.map((start) => {
      let previous: Choice | null = null;
      for (const choice of choices) {
        if (choice.placed.start + choice.placed.count <= start && better(choice, previous)) previous = choice;
      }
      return {
        placed: { block, start, count: code.length },
        total: (previous?.total ?? 0) + 1,
        distance: (previous?.distance ?? 0) + Math.abs(start - expected),
        previous,
      };
    });
    for (const choice of added) if (better(choice, best)) best = choice;
    choices.push(...added);
  }
  const placed: PlacedBlock[] = [];
  for (let choice: Choice | null = best; choice; choice = choice.previous) placed.unshift(choice.placed);

  // Nothing is left of a deletion to look for, but it moves together with the blocks next to it.
  return ordered.flatMap(({ block, code, expected }): PlacedBlock[] => {
    if (code.length > 0) return placed.filter((item) => item.block === block);
    const above = placed.findLast((item) => firstRow(item.block) < expected);
    const near = above ?? placed.find((item) => firstRow(item.block) >= expected);
    const moved = expected + (near ? near.start - firstRow(near.block) : 0);
    return [{ block, start: Math.max(0, Math.min(Math.max(moved, above ? above.start + above.count : 0), text.length - 1)), count: 0 }];
  });
}

interface RemovedRun {
  /** Offset, inside the block, of the current line that follows the deletion. */
  readonly offset: number;
  readonly lines: readonly string[];
}

/** The deleted lines of a block, by the place they were deleted from. */
export function removedRuns(block: Block): RemovedRun[] {
  const runs: { offset: number; lines: string[] }[] = [];
  let offset = 0;
  let open = false;
  for (const line of block.lines) {
    if (line.kind !== 'removed') {
      offset++;
      open = false;
      continue;
    }
    if (!open) runs.push({ offset, lines: [] });
    open = true;
    runs.at(-1)!.lines.push(plain(line.text));
  }
  return runs;
}
