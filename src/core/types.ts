import type { OutsideChange } from './edits/proposal.ts';

export type LineKind = 'context' | 'added' | 'removed';

export interface DiffLine {
  readonly kind: LineKind;
  readonly text: string;
  readonly oldNo?: number;
  readonly newNo?: number;
}

export type ChangeKind = 'added' | 'modified' | 'removed';
export type FileStatus = 'added' | 'modified' | 'deleted';

export interface Block {
  /** Changes whenever the text or the place changes. */
  readonly id: string;
  readonly path: string;
  /** `meta` blocks describe changes without lines: renames, binaries, modes. */
  readonly kind: 'code' | 'meta';
  readonly change: ChangeKind;
  /** Enclosing declaration, when it can be told from the text. */
  readonly label: string | null;
  readonly note?: string;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
  /** Hash of the exact bytes shown in the block. */
  readonly fingerprint: string;
  /** Content hashes of the whole file, before and after. Empty when unknown. */
  readonly oldBlob: string;
  readonly newBlob: string;
  /** The block is a part of a file that does not exist in the base. */
  readonly inNewFile: boolean;
  /** A whole function, with the lines that did not change, and nothing around it. */
  readonly isFunction?: true;
  /**
   * How much of the function or class it is named after comes before and after its lines: the lines
   * around it stop there. A side is missing where nothing says how far they can go.
   * `comment`: how many lines of a comment that function or class starts with.
   */
  readonly frame?: { readonly above?: number; readonly comment?: number; readonly below?: number };
  /**
   * It shows only a part of the function or class it is named after, or is not its only change.
   * `lines`: how long the function is; missing when it is something else.
   */
  readonly part?: { readonly index: number; readonly count: number; readonly lines?: number };
  /** The lines around depend on it, so it cannot be put back alone. */
  readonly isBound?: true;
}

export interface FileChange {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: FileStatus;
  readonly oldBlob: string;
  readonly newBlob: string;
  readonly generated: boolean;
  /** The current version can be shown in full, as text. */
  readonly readable: boolean;
  /** The file on disk can be edited safely: regular, UTF-8 text. */
  readonly editable: boolean;
  /** Edited almost everywhere, so it is read again as a whole. */
  readonly rewritten?: true;
  readonly blocks: readonly Block[];
}

export interface Snapshot {
  /** The tree the working files are compared with. */
  readonly base: string;
  readonly files: readonly FileChange[];
}

export type BlockStatus = 'needs_review' | 'draft' | 'sent' | 'ok';

/** What a comment remembers about its block, to find it again later. */
export interface Anchor {
  readonly path: string;
  readonly label: string | null;
  /**
   * `file`: the comment is about the whole file, not about one block.
   * `lines`: about lines that did not change, and so have no block; `code` is only them.
   */
  readonly kind: 'code' | 'meta' | 'file' | 'lines';
  readonly fingerprint: string;
  readonly oldBlob: string;
  readonly newBlob: string;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly inNewFile: boolean;
  readonly code: readonly string[];
  readonly removed: readonly string[];
  /** How many lines of `code`, at its start and at its end, are only there for context. */
  readonly context?: readonly [above: number, below: number];
  /** The lines of the old file that no other block had changed then, counted from 0. */
  readonly untouched?: readonly [from: number, to: number];
  /** For `lines`: what is right above and below them, to tell them from others that are the same. */
  readonly around?: readonly [above: string, below: string];
}

/** Lines of the file as it is now, or deleted ones, counted from 1. */
export interface LineRange {
  readonly side: 'new' | 'old';
  readonly start: number;
  readonly count: number;
}

/** The lines a comment is about, with their numbers in the version it was written about. */
export interface CommentedLines {
  readonly side: LineRange['side'];
  readonly start: number;
  readonly code: readonly string[];
}

export interface Thread {
  readonly id: string;
  state: 'draft' | 'sent';
  comment: string;
  /** Missing: it is about the whole block, or the whole file. */
  lines?: CommentedLines;
  code?: string;
  /** What the proposed code needs changed elsewhere in the file. */
  outside?: readonly OutsideChange[];
  /** The user wrote this version of the block, so the agent is not expected to change it. */
  own?: boolean;
  /** A draft the user keeps for a later message. */
  held?: boolean;
  /** Its number in the last message, which the agent answers by. */
  number?: number;
  /** What was asked about the same code before, from the first request on. */
  earlier?: readonly string[];
  /** The block as it was when the comment was written or sent. */
  origin: Anchor;
  /** The block as last seen; follows the code from version to version. */
  track: Anchor;
}

export function currentCode(block: Block): string[] {
  return block.lines.filter((line) => line.kind !== 'removed').map((line) => line.text);
}

/** How many lines of a block, at its start and at its end, are only there for context. */
export function contextOf({ lines }: Pick<Block, 'lines'>): readonly [above: number, below: number] {
  const first = lines.findIndex((line) => line.kind !== 'context');
  return first === -1 ? [0, 0] : [first, lines.length - 1 - lines.findLastIndex((line) => line.kind !== 'context')];
}

export function anchorOf(block: Block): Anchor {
  return {
    path: block.path,
    label: block.label,
    kind: block.kind,
    fingerprint: block.fingerprint,
    oldBlob: block.oldBlob,
    newBlob: block.newBlob,
    oldStart: block.oldStart,
    oldCount: block.oldCount,
    newStart: block.newStart,
    newCount: block.newCount,
    inNewFile: block.inNewFile,
    code: currentCode(block),
    removed: block.lines.filter((line) => line.kind === 'removed').map((line) => line.text),
    ...(block.lines.length > 0 && { context: contextOf(block) }),
  };
}

export function fileAnchor(file: FileChange): Anchor {
  return {
    path: file.path,
    label: null,
    kind: 'file',
    fingerprint: file.newBlob || file.blocks.map((block) => block.fingerprint).join(' '),
    oldBlob: file.oldBlob,
    newBlob: file.newBlob,
    oldStart: 0,
    oldCount: 0,
    newStart: 0,
    newCount: 0,
    inNewFile: file.status === 'added',
    code: [],
    removed: [],
  };
}

/**
 * The only block of a file that changed as a whole, such as an image: there is nothing
 * inside it to talk about apart from the file itself.
 */
export function wholeBlock(file: FileChange | undefined): Block | null {
  const only = file?.blocks.length === 1 ? file.blocks[0]! : null;
  return only?.kind === 'meta' ? only : null;
}

export function allBlocks(snapshot: Snapshot): Block[] {
  return snapshot.files.flatMap((file) => file.blocks);
}
