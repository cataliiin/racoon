import { type Block, type FileChange, type Snapshot } from './types.ts';

/** An approved change to an existing file, tied to its exact place. */
export interface HunkApproval {
  base: string;
  oldBlob: string;
  oldStart: number;
  newBlob: string;
  newStart: number;
  fingerprint: string;
}

/** New files have no old version to point at, so the order of blocks is kept. */
export interface NewFileApproval {
  base: string;
  blocks: { fingerprint: string; ok: boolean }[];
}

export interface FileApprovals {
  hunks: HunkApproval[];
  newFile?: NewFileApproval;
}

export type Approvals = Map<string, FileApprovals>;

/**
 * The text must be identical, and so must the place: either the same position in
 * the same old version, or the same position in the same new version. The second
 * one carries approvals over a commit or a different starting point.
 */
function matches(approval: HunkApproval, block: Block): boolean {
  if (approval.fingerprint !== block.fingerprint) return false;
  const sameOldPlace = approval.oldBlob === block.oldBlob && approval.oldStart === block.oldStart;
  const sameNewPlace =
    block.newBlob !== '' &&
    approval.newBlob === block.newBlob &&
    approval.newStart === block.newStart;
  return sameOldPlace || sameNewPlace;
}

function hunkApproval(block: Block, base: string): HunkApproval {
  const { oldBlob, oldStart, newBlob, newStart, fingerprint } = block;
  return { base, oldBlob, oldStart, newBlob, newStart, fingerprint };
}

/** Pairs of indexes that keep their relative order (longest common subsequence). */
function align(before: readonly string[], after: readonly string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    pairs.set(start, start);
    start++;
  }
  const a = before.slice(start);
  const b = after.slice(start);
  // Refusing to match is always safe: the blocks just have to be read again.
  if (a.length * b.length > 4_000_000) return pairs;
  const width = b.length + 1;
  const best = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * width + j] =
        a[i] === b[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    }
  }
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.set(start + i++, start + j++);
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
    else j++;
  }
  return pairs;
}

function countOf(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function newFileBlocks(file: FileChange): Block[] {
  return file.blocks.filter((block) => block.inNewFile);
}

function carryNewFile(previous: NewFileApproval, blocks: readonly Block[]): boolean[] {
  const before = previous.blocks.map((block) => block.fingerprint);
  const after = blocks.map((block) => block.fingerprint);
  const countBefore = countOf(before);
  const countAfter = countOf(after);
  const ok = after.map(() => false);
  for (const [from, to] of align(before, after)) {
    const fingerprint = after[to]!;
    // With a copy added or removed there is no telling which one was read.
    if (countBefore.get(fingerprint) !== countAfter.get(fingerprint)) continue;
    ok[to] = previous.blocks[from]!.ok;
  }
  return ok;
}

export interface Reconciled {
  /** Ids of the blocks that are still exactly what was approved. */
  approved: Set<string>;
  /** The approvals worth keeping, moved to their current place. */
  approvals: Approvals;
}

export function reconcile(previous: Approvals, snapshot: Snapshot): Reconciled {
  const approved = new Set<string>();
  const approvals: Approvals = new Map();
  const files = new Map(snapshot.files.map((file) => [file.path, file]));

  for (const [path, record] of previous) {
    const file = files.get(path);
    const kept: FileApprovals = { hunks: [] };

    const current = file?.blocks.filter((block) => !block.inNewFile) ?? [];
    const fresh = new Map<string, HunkApproval>();
    for (const approval of record.hunks) {
      const block = current.find((candidate) => matches(approval, candidate));
      if (block) {
        approved.add(block.id);
        fresh.set(block.id, hunkApproval(block, snapshot.base));
      }
      // Seen here and changed: forget it. Seen from another base: it may still
      // be valid there.
      const observed =
        approval.base === snapshot.base || (file !== undefined && approval.oldBlob === file.oldBlob);
      if (!observed) kept.hunks.push(approval);
    }
    kept.hunks.push(...fresh.values());

    if (record.newFile) {
      const blocks = file ? newFileBlocks(file) : [];
      if (blocks.length > 0) {
        const ok = carryNewFile(record.newFile, blocks);
        blocks.forEach((block, index) => ok[index] && approved.add(block.id));
        kept.newFile = {
          base: snapshot.base,
          blocks: blocks.map((block, index) => ({
            fingerprint: block.fingerprint,
            ok: ok[index]!,
          })),
        };
      } else if (record.newFile.base !== snapshot.base) {
        kept.newFile = record.newFile;
      }
    }
    if (kept.hunks.length > 0 || kept.newFile?.blocks.some((block) => block.ok)) {
      approvals.set(path, kept);
    }
  }
  return { approved, approvals };
}

/** Records or withdraws an approval. The approvals must be reconciled already. */
export function setApproved(
  approvals: Approvals,
  snapshot: Snapshot,
  block: Block,
  ok: boolean,
): void {
  const file = snapshot.files.find((candidate) => candidate.path === block.path);
  if (!file) return;
  const record = approvals.get(block.path) ?? { hunks: [] };
  approvals.set(block.path, record);

  if (block.inNewFile) {
    const blocks = newFileBlocks(file);
    record.newFile ??= {
      base: snapshot.base,
      blocks: blocks.map(({ fingerprint }) => ({ fingerprint, ok: false })),
    };
    const entry = record.newFile.blocks[blocks.findIndex(({ id }) => id === block.id)];
    if (entry) entry.ok = ok;
    return;
  }
  record.hunks = record.hunks.filter((approval) => !matches(approval, block));
  if (ok) record.hunks.push(hunkApproval(block, snapshot.base));
}
