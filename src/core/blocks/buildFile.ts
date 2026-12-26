import { hunkNamer } from '../code/names.ts';
import { splitFile } from '../code/splitFile.ts';
import { splitHunk } from '../diff/hunks.ts';
import { decodeBytes, type RawFile, type RawHunk } from '../diff/parseDiff.ts';
import { isNotebook } from '../formats/notebook.ts';
import type { Block, FileChange, FileStatus } from '../types.ts';
import { functionPieces, type Piece } from './functionBlocks.ts';
import { BlockMaker, type Context, hash } from './makeBlock.ts';
import { notebookBlocks } from './notebookBlocks.ts';
import { isRewritten, rewrittenBlocks } from './rewrittenBlocks.ts';

const GENERATED =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock|packages\.lock\.json)$|\.min\.(?:js|css)$|\.(?:js|css)\.map$|\.snap$/;

export interface FileOnDisk {
  /** Null when the content is not available as text. */
  text: string | null;
  editable: boolean;
  /** Over the size from which Git no longer looks for lines. */
  isLarge?: boolean;
}

/** The functions of a new file, or its chapters. Together they have all its lines. */
function newFileBlocks(hunk: RawHunk, context: Context): Block[] {
  const maker = new BlockMaker(context, true);
  return splitFile(context.path, hunk.lines.map((line) => decodeBytes(line.raw))).map(({ start, end, label }) =>
    maker.make({ oldStart: 0, oldCount: 0, newStart: start + 1, newCount: end - start, lines: hunk.lines.slice(start, end) }, label));
}

/** Everything about a file that has no lines to show still needs a block. */
function metaNote(raw: RawFile, isLarge: boolean): string | null {
  if (raw.unreadable) return `${raw.added ? 'New file' : 'File'} that cannot be read now. Another program may be using it.`;
  const notes: string[] = [];
  if (raw.renamed) notes.push(`Renamed from ${raw.oldPath}`);
  if (raw.oldMode && raw.newMode) notes.push(`Permissions: ${raw.oldMode} → ${raw.newMode}`);
  if (raw.added && raw.newMode !== '100644') notes.push(`New special file (mode ${raw.newMode})`);
  if (raw.binary) {
    notes.push(
      isLarge ? `${raw.added ? 'New file' : 'File changed'}, too large to show`
      : raw.added ? 'New binary file' : raw.deleted ? 'Binary file deleted' : 'Binary file changed',
    );
  } else if (raw.hunks.length === 0 && notes.length === 0) {
    notes.push(raw.added ? 'New empty file' : raw.deleted ? 'Empty file deleted' : 'File changed');
  }
  return notes.length > 0 ? notes.join(' · ') : null;
}

function metaBlock(raw: RawFile, context: Context, note: string): Block {
  const { path } = context;
  // With lines alongside, each edit has its own block and must not reset this one.
  const blobs = raw.hunks.length === 0;
  const oldBlob = blobs ? context.oldBlob : '';
  const newBlob = blobs ? context.newBlob : '';
  const fingerprint = hash(note, oldBlob, newBlob);
  return {
    id: hash(path, 'meta', fingerprint),
    path, kind: 'meta',
    change: raw.added ? 'added' : raw.deleted ? 'removed' : 'modified',
    label: null, note, oldStart: -1, oldCount: 0, newStart: -1, newCount: 0,
    lines: [], fingerprint, oldBlob, newBlob, inNewFile: false,
  };
}

/** `oldText`: the old version, one character per byte; needed only for notebooks, rewritten files and whole functions. */
export function buildFile(raw: RawFile, disk: FileOnDisk, oldText: string | null = null): FileChange {
  const path = raw.deleted ? raw.oldPath : raw.newPath;
  const context: Context = { path, oldBlob: raw.oldBlob, newBlob: raw.newBlob };
  const note = metaNote(raw, disk.isLarge ?? false);
  const blocks: Block[] = note ? [metaBlock(raw, context, note)] : [];
  const cells = isNotebook(path) ? notebookBlocks(raw, context, oldText) : null;
  const rewritten = isRewritten(raw, disk.text) ? rewrittenBlocks(raw, context, oldText) : null;
  if (cells ?? rewritten) blocks.push(...(cells ?? rewritten)!);
  else if (raw.added) blocks.push(...raw.hunks.flatMap((hunk) => newFileBlocks(hunk, context)));
  else if (raw.hunks.length > 0) {
    const nameOf = hunkNamer(path, raw.deleted ? null : disk.text?.split('\n') ?? null, oldText?.split('\n').map(decodeBytes) ?? null);
    const maker = new BlockMaker(context, false);
    const inFunctions = oldText === null || raw.deleted || isNotebook(path) ? null : functionPieces(path, raw, oldText);
    const pieces: readonly (RawHunk & Partial<Piece>)[] = inFunctions ?? raw.hunks.flatMap(splitHunk);
    blocks.push(...pieces.map((piece) => ({
      ...maker.make(piece, (lines) => nameOf(lines, piece.newCount === 0 ? piece.newStart : piece.newStart - 1)),
      ...(piece.isFunction && { isFunction: true as const }), ...(piece.frame && { frame: piece.frame }), ...(piece.part && { part: piece.part }),
    })));
  }
  const status: FileStatus = raw.added ? 'added' : raw.deleted ? 'deleted' : 'modified';
  return {
    path, status, blocks,
    ...(raw.renamed && { oldPath: raw.oldPath }),
    ...(rewritten && { rewritten: true as const }),
    oldBlob: raw.oldBlob, newBlob: raw.newBlob,
    generated: GENERATED.test(path),
    readable: disk.text !== null && !raw.deleted,
    editable: disk.editable && !raw.deleted && !raw.binary,
  };
}

/** One entry per path (a type change arrives as two), generated files last. */
export function arrangeFiles(files: readonly FileChange[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const file of files) {
    const other = byPath.get(file.path);
    byPath.set(
      file.path,
      other
        ? { ...file, status: 'modified', readable: false, editable: false, blocks: [...other.blocks, ...file.blocks] }
        : file,
    );
  }
  return [...byPath.values()].sort(
    (a, b) => Number(a.generated) - Number(b.generated) || (a.path < b.path ? -1 : 1),
  );
}
