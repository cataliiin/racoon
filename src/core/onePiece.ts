import { isNotebook } from './notebook.ts';
import type { Block, FileChange } from './types.ts';

/**
 * A new file is read from top to bottom, so it counts as one block. The blocks inside are
 * only its parts: each can have its own comment, and comes back alone when it changes.
 * Notebooks stay a list of cells.
 */
export function isOnePiece(file: FileChange | undefined): boolean {
  return file?.status === 'added' && !isNotebook(file.path) && file.blocks.some((block) => block.kind === 'code');
}

/** All the parts of a new file as a single block, for when the file leaves the project. */
export function joined(file: FileChange): Block {
  const parts = file.blocks.filter((block) => block.kind === 'code');
  const [first] = parts;
  const lines = parts.flatMap((part) => part.lines);
  return {
    ...first!, id: `file:${file.path}:${file.newBlob}`, label: null, lines,
    newStart: 1, newCount: lines.length, fingerprint: parts.map((part) => part.fingerprint).join(' '),
  };
}
