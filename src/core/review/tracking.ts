import { type Anchor, type Block, currentCode, type FileChange, type Snapshot } from '../types.ts';
import { movedSimilarity, significant, similarity } from '../diff/similarity.ts';

/** The best candidate, only if it is good enough and clearly ahead of the rest. */
function clearWinner(
  anchor: Anchor,
  blocks: readonly Block[],
  minimum: number,
  score = similarity,
): Block | null {
  const ranked = blocks
    .map((block) => ({ block, score: score(anchor.code, currentCode(block)) }))
    .sort((a, b) => b.score - a.score);
  const [best, second] = ranked;
  if (!best || best.score < minimum) return null;
  return second && best.score - second.score < 0.15 ? null : best.block;
}

function only<T>(values: readonly T[]): T | null {
  return values.length === 1 ? values[0]! : null;
}

/** Like `overlapsOldRange`, without blocks that are only next to each other. */
function sharesOldRange(anchor: Anchor, block: Block): boolean {
  // New code is between two old lines: here the numbers are those of the places between lines.
  const [from, to] = anchor.oldCount === 0 ? [anchor.oldStart, anchor.oldStart] : [anchor.oldStart - 1, anchor.oldStart - 1 + anchor.oldCount];
  const [start, end] = block.oldCount === 0 ? [block.oldStart, block.oldStart] : [block.oldStart - 1, block.oldStart - 1 + block.oldCount];
  return (from < end && start < to) || (from === start && to === end);
}

function overlapsOldRange(anchor: Anchor, block: Block): boolean {
  // Pure insertions have an empty old range; it still has a position.
  const anchorEnd = anchor.oldStart + Math.max(anchor.oldCount, 1);
  const blockEnd = block.oldStart + Math.max(block.oldCount, 1);
  return anchor.oldStart < blockEnd && block.oldStart < anchorEnd;
}

/** The same change made to other old code: a twin, not the block that was commented on. */
function isAnotherChange(anchor: Anchor, block: Block): boolean {
  return !anchor.inNewFile && !block.inNewFile && block.oldBlob === anchor.oldBlob &&
    block.oldCount > 0 && block.lines.some((line) => line.kind === 'removed') && !overlapsOldRange(anchor, block);
}

function findInFile(anchor: Anchor, file: FileChange): Block | null {
  if (anchor.kind === 'meta') return file.blocks.find((block) => block.kind === 'meta' && block.label === anchor.label) ?? null;
  const blocks = file.blocks.filter((block) => block.kind === 'code');

  const identical = blocks.filter((block) => block.fingerprint === anchor.fingerprint && !isAnotherChange(anchor, block));
  const samePlace = identical.find(
    (block) =>
      (!block.inNewFile &&
        block.oldBlob === anchor.oldBlob &&
        block.oldStart === anchor.oldStart) ||
      (block.newBlob === anchor.newBlob && block.newStart === anchor.newStart),
  );
  if (samePlace) return samePlace;
  if (identical.length === 1) return identical[0]!;

  if (!anchor.inNewFile && file.oldBlob === anchor.oldBlob) {
    const overlapping = blocks.filter((block) => overlapsOldRange(anchor, block));
    // A new function and the one above it touch the same old line, but have nothing else in common.
    return only(overlapping.filter((block) => sharesOldRange(anchor, block))) ?? clearWinner(anchor, overlapping, 0.6);
  }
  const sameName = blocks.filter((block) => anchor.label && block.label === anchor.label);
  return only(sameName) ?? clearWinner(anchor, blocks, 0.6);
}

/**
 * Finds the block a comment belongs to after the code has changed. Returns null
 * when it is not certain; the comment then stays at file level.
 */
export function locate(anchor: Anchor, snapshot: Snapshot): Block | null {
  const file =
    snapshot.files.find((candidate) => candidate.path === anchor.path) ??
    snapshot.files.find((candidate) => candidate.oldPath === anchor.path);
  const inFile = file ? findInFile(anchor, file) : null;
  if (anchor.kind === 'meta' || significant(anchor.code).length < 3) return inFile;
  if (inFile && similarity(anchor.code, currentCode(inFile)) >= 0.5) return inFile;

  // Moved: only when nearly identical and unmistakable.
  const elsewhere = snapshot.files.flatMap((candidate) =>
    candidate.blocks.filter((block) => block.kind === 'code' && block.change !== 'removed' && !isAnotherChange(anchor, block)),
  );
  return clearWinner(anchor, elsewhere, 0.85, movedSimilarity) ?? inFile;
}
