import { isNotebook } from '../formats/notebook.ts';
import type { Block, FileChange } from '../types.ts';

/**
 * A new file, or one written almost all over again, is read from top to bottom, so it counts
 * as one block. The blocks inside are only its parts: each can have its own comment, and
 * comes back alone when it changes.
 * Notebooks stay a list of cells.
 */
export function isOnePiece(file: FileChange | undefined): boolean {
  return file !== undefined && (file.status === 'added' || file.rewritten === true) && !isNotebook(file.path) && file.blocks.some((block) => block.kind === 'code');
}

/** All the parts of a file as a single block, for when the file is deleted or gets its old code back. */
export function joined(file: FileChange): Block {
  const parts = file.blocks.filter((block) => block.kind === 'code');
  const [first] = parts;
  const lines = parts.flatMap((part) => part.lines);
  const countOf = (other: 'added' | 'removed') => lines.filter((line) => line.kind !== other).length;
  return {
    ...first!, id: `file:${file.path}:${file.newBlob}`, label: file.rewritten ? 'Whole file' : null, lines,
    ...(file.rewritten && { change: 'modified', oldStart: 1, oldCount: countOf('added') }),
    newStart: 1, newCount: countOf('removed'), fingerprint: parts.map((part) => part.fingerprint).join(' '),
  };
}
