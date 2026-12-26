import { createHash } from 'node:crypto';
import {
  cellLabel, type CellLines, compareCells, endsWithComma, type FileLine, isNotebook, type NotebookLines, pairCells, readNotebook,
} from '../formats/notebook.ts';
import { alignAll } from './align.ts';
import { decodeBytes, type RawFile, type RawHunk, type RawLine } from './parseDiff.ts';
import { functionPieces, type Piece, splitHunk } from './functionBlocks.ts';
import { hunkNamer, listNames, splitFile } from './splitFile.ts';
import type { Segment } from './symbols.ts';
import { similarity } from '../review/tracking.ts';
import type { Block, ChangeKind, DiffLine, FileChange, FileStatus } from '../types.ts';

const GENERATED =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock|packages\.lock\.json)$|\.min\.(?:js|css)$|\.(?:js|css)\.map$|\.snap$/;

function hash(...parts: readonly (string | number)[]): string {
  return hashAll(parts);
}

/** For lists of any length: too many arguments would fill the stack. */
function hashAll(parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function fingerprintOf(lines: readonly RawLine[]): string {
  return hashAll(lines.map((line) => `${line.kind[0]}${line.noNewline ? '\\' : ' '}${line.raw}`));
}

function changeOf(lines: readonly RawLine[]): ChangeKind {
  const added = lines.some((line) => line.kind === 'added');
  const removed = lines.some((line) => line.kind === 'removed');
  return added && removed ? 'modified' : added ? 'added' : 'removed';
}

function numbered(hunk: RawHunk): DiffLine[] {
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  return hunk.lines.map((line) => ({
    kind: line.kind,
    text: decodeBytes(line.raw),
    ...(line.kind !== 'added' && { oldNo: oldNo++ }),
    ...(line.kind !== 'removed' && { newNo: newNo++ }),
  }));
}

interface Context {
  path: string;
  oldBlob: string;
  newBlob: string;
}

type NameOf = ReturnType<typeof hunkNamer>;

function hunkBlock(hunk: RawHunk, context: Context, nameOf: NameOf): Block {
  const { path, oldBlob, newBlob } = context;
  const lines = numbered(hunk);
  const fingerprint = fingerprintOf(hunk.lines);
  return {
    id: hash(path, oldBlob, hunk.oldStart, fingerprint),
    path, kind: 'code', change: changeOf(hunk.lines),
    label: nameOf(lines, hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1),
    oldStart: hunk.oldStart, oldCount: hunk.oldCount,
    newStart: hunk.newStart, newCount: hunk.newCount,
    lines, fingerprint, oldBlob, newBlob, inNewFile: false,
  };
}

function pieceBlocks(pieces: readonly Piece[], context: Context, nameOf: NameOf): Block[] {
  const seen = new Map<string, number>();
  return pieces.map((piece) => {
    const block = { ...hunkBlock(piece, context, nameOf), ...(piece.isFunction && { isFunction: true as const }), ...(piece.frame && { frame: piece.frame }), ...(piece.part && { part: piece.part }) };
    // The same new function twice in one place: an Ok for one must not count for the other.
    const occurrence = seen.get(block.id) ?? 0;
    seen.set(block.id, occurrence + 1);
    if (occurrence === 0) return block;
    const fingerprint = hash(block.fingerprint, occurrence);
    return { ...block, fingerprint, id: hash(context.path, context.oldBlob, block.oldStart, fingerprint) };
  });
}

function newFileBlocks(hunk: RawHunk, context: Context): Block[] {
  const { path, oldBlob, newBlob } = context;
  const lines = numbered(hunk);
  const seen = new Map<string, number>();
  const segments = splitFile(path, lines.map((line) => line.text));
  return segments.map(({ start, end, label }) => {
    const fingerprint = fingerprintOf(hunk.lines.slice(start, end));
    const occurrence = seen.get(fingerprint) ?? 0;
    seen.set(fingerprint, occurrence + 1);
    return {
      id: hash(path, 'new', occurrence, fingerprint),
      path, kind: 'code', change: 'added', label,
      oldStart: 0, oldCount: 0, newStart: start + 1, newCount: end - start,
      lines: lines.slice(start, end), fingerprint, oldBlob, newBlob, inNewFile: true,
    };
  });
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

export interface FileOnDisk {
  /** Null when the content is not available as text. */
  text: string | null;
  editable: boolean;
  /** Over the size from which Git no longer looks for lines. */
  isLarge?: boolean;
}

/** Both versions of a file, from the old one and the changes. Null when they do not fit. */
function bothVersions(raw: RawFile, oldText: string | null): { old: FileLine[]; now: FileLine[] } | null {
  const before = oldText?.split('\n') ?? [];
  const old: FileLine[] = before.map((line, index) => ({ raw: line, noNewline: index === before.length - 1 }));
  if (before.at(-1) === '') old.pop();
  const now: FileLine[] = [];
  let at = 0;
  for (const hunk of raw.hunks) {
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    while (at < start && at < old.length) now.push(old[at++]!);
    for (const line of hunk.lines) {
      if (line.kind !== 'added' && old[at++]?.raw !== line.raw) return null;
      if (line.kind !== 'removed') now.push({ raw: line.raw, noNewline: line.noNewline });
    }
  }
  return { old, now: [...now, ...old.slice(at)] };
}

/** What a part of a file became, line by line. */
function partLines(old: readonly FileLine[], now: readonly FileLine[]): RawLine[] {
  const keyOf = ({ raw, noNewline }: FileLine) => `${noNewline ? '\\' : ' '}${raw}`;
  const steps = alignAll(old, now, keyOf);
  return steps.map(([from, to]) => ({ kind: from && to ? 'context' : from ? 'removed' : 'added', ...(to ?? from)! }));
}

const SETTINGS = 'Notebook settings';

/** Lines that every notebook has say nothing. */
const isEmptyFrame = (lines: readonly FileLine[]) => /^[\s{}[\],]*(?:"cells":)?[\s{}[\],]*$/.test(lines.map((line) => line.raw).join('\n'));

/**
 * One block for each cell, with all the lines of the cell, so that it can be read as one.
 * Null when the file is not a notebook that can be taken apart; it is then shown as text.
 */
function notebookBlocks(raw: RawFile, context: Context, oldText: string | null): Block[] | null {
  if (raw.deleted || raw.hunks.length === 0 || (!raw.added && oldText === null)) return null;
  const versions = bothVersions(raw, oldText);
  const now = versions && readNotebook(versions.now);
  const old = raw.added ? { head: [], cells: [], tail: [] } satisfies NotebookLines : versions && readNotebook(versions.old);
  if (!old || !now) return null;

  const { path, oldBlob, newBlob } = context;
  const blocks: Block[] = [];
  const seen = new Map<string, number>();
  const again: { cell: number; lines: string }[] = [];
  let [oldLine, newLine] = [0, 0];
  const add = (label: string, before: readonly FileLine[], after: readonly FileLine[], isBound: boolean) => {
    const lines = partLines(before, after);
    const hunk: RawHunk = {
      oldStart: before.length > 0 ? oldLine + 1 : oldLine, oldCount: before.length,
      newStart: after.length > 0 ? newLine + 1 : newLine, newCount: after.length, lines,
    };
    const { lines: _lines, ...place } = hunk;
    const print = fingerprintOf(lines);
    // The same cell twice in one place: an Ok for one must not count for the other.
    const twin = `${raw.added ? '' : hunk.oldStart} ${print}`;
    const occurrence = seen.get(twin) ?? 0;
    seen.set(twin, occurrence + 1);
    const fingerprint = raw.added || occurrence === 0 ? print : hash(print, occurrence);
    blocks.push({
      id: raw.added ? hash(path, 'new', occurrence, fingerprint) : hash(path, oldBlob, hunk.oldStart, fingerprint),
      path, kind: 'code', change: changeOf(lines), label, ...place, ...(raw.added && { oldStart: 0 }),
      lines: numbered(hunk), fingerprint, oldBlob, newBlob, inNewFile: raw.added, ...(isBound && { isBound }),
    });
  };
  const frame = (before: readonly FileLine[], after: readonly FileLine[]) => {
    const isSame = before.length === after.length && before.every((line, index) => line.raw === after[index]!.raw && line.noNewline === after[index]!.noNewline);
    if (!isSame && !(before.length === 0 && isEmptyFrame(after))) add(SETTINGS, before, after, isFrameBound);
    oldLine += before.length;
    newLine += after.length;
  };

  // Without cells the list opens and closes on one line, with them it takes several.
  const isFrameBound = (old.cells.length === 0) !== (now.cells.length === 0);
  frame(old.head, now.head);
  const lastCell = now.head.length + now.cells.reduce((sum, { lines }) => sum + lines.length, 0);
  for (const [from, to] of pairCells(old.cells, now.cells)) {
    const before: CellLines | null = from === null ? null : old.cells[from]!;
    const after: CellLines | null = to === null ? null : now.cells[to]!;
    const difference = before && after ? compareCells(before, after) : 'changed';
    if (difference === 'again') again.push({ cell: to!, lines: fingerprintOf(partLines(before!.lines, after!.lines)) });
    else if (difference === 'changed') {
      const commas = [before, after].map((cell) => cell !== null && endsWithComma(cell.lines));
      const isBound = before && after ? commas[0] !== commas[1]
        // Without its comma it was the last one, and the cell before it would need another end.
        : after ? !commas[1] : !commas[0] || newLine >= lastCell;
      add(cellLabel((to ?? from)!, !after), before?.lines ?? [], after?.lines ?? [], isBound);
    }
    oldLine += before?.lines.length ?? 0;
    newLine += after?.lines.length ?? 0;
  }
  frame(old.tail, now.tail);
  if (again.length > 0) {
    const cells = again.map(({ cell }) => cell + 1);
    const note = `${cells.length === 1 ? 'Cell' : 'Cells'} ${cells.join(', ')}: the code and the output are the same. Only the run number, the run time or the way the file is saved is different.`;
    const fingerprint = hash('again', ...again.map(({ cell, lines }) => `${cell} ${lines}`));
    blocks.push({
      id: hash(path, 'again', fingerprint), path, kind: 'meta', change: 'modified', label: 'Only run again', note,
      oldStart: -1, oldCount: 0, newStart: -1, newCount: 0, lines: [], fingerprint, oldBlob: '', newBlob: '', inNewFile: false,
    });
  }
  return blocks.length > 0 ? blocks : null;
}

/** From this share of changed lines on, in both versions, a file counts as rewritten. */
const REWRITTEN = 0.75;

/** Whether most of the old lines are gone and most of the current ones are new. Braces and blank lines say nothing. */
export function isRewritten(raw: RawFile, text: string | null): boolean {
  if (raw.added || raw.deleted || raw.binary || raw.hunks.length === 0 || text === null || isNotebook(raw.newPath)) return false;
  const count = (lines: readonly string[]) => lines.filter((line) => /[\p{L}\p{N}]/u.test(line)).length;
  const changed = (kind: RawLine['kind']) =>
    count(raw.hunks.flatMap(({ lines }) => lines.filter((line) => line.kind === kind).map((line) => decodeBytes(line.raw))));
  const [added, removed] = [changed('added'), changed('removed')];
  const now = count(text.split('\n'));
  const old = now - added + removed;
  return added > now * REWRITTEN && removed > old * REWRITTEN;
}

type SegmentStep = readonly [old: readonly Segment[], now: Segment | null];

/** Pairs the functions of two versions, by name and place, then by what is in them. */
function pairSegments(
  old: readonly Segment[], now: readonly Segment[], oldText: readonly string[], text: readonly string[],
): SegmentStep[] {
  const steps: SegmentStep[] = [];
  let [removed, added]: [Segment[], Segment[]] = [[], []];
  const flush = () => {
    let next = 0;
    let gone: Segment[] = [];
    // What was deleted in one place is read together.
    const drop = () => {
      if (gone.length > 0) steps.push([gone, null]);
      gone = [];
    };
    for (const from of removed) {
      const found = added.findIndex((to, index) => index >= next &&
        similarity(oldText.slice(from.start, from.end), text.slice(to.start, to.end)) >= 0.5);
      if (found === -1) {
        gone.push(from);
        continue;
      }
      drop();
      while (next < found) steps.push([[], added[next++]!]);
      steps.push([[from], added[next++]!]);
    }
    drop();
    while (next < added.length) steps.push([[], added[next++]!]);
    [removed, added] = [[], []];
  };
  for (const [from, to] of alignAll(old, now, ({ label }) => label ?? '')) {
    if (from && to) {
      flush();
      steps.push([[from], to]);
    } else if (from) removed.push(from);
    else added.push(to!);
  }
  flush();
  return steps;
}

/**
 * One block for each function of a rewritten file, next to what it was before. Together they
 * cover every change. Null when there is nothing to gain, or when the versions do not fit.
 */
function rewrittenBlocks(raw: RawFile, context: Context, oldText: string | null): Block[] | null {
  const versions = oldText === null ? null : bothVersions(raw, oldText);
  if (!versions) return null;
  const { path, oldBlob, newBlob } = context;
  const [before, after] = [versions.old, versions.now].map((lines) => lines.map((line) => decodeBytes(line.raw))) as [string[], string[]];
  const blocks: Block[] = [];
  const seen = new Map<string, number>();
  let [oldLine, newLine] = [0, 0];
  for (const [from, to] of pairSegments(splitFile(path, before), splitFile(path, after), before, after)) {
    const [oldCount, newCount] = [from.reduce((sum, { start, end }) => sum + end - start, 0), to ? to.end - to.start : 0];
    const lines = partLines(versions.old.slice(oldLine, oldLine + oldCount), versions.now.slice(newLine, newLine + newCount));
    const place = {
      oldStart: oldCount > 0 ? oldLine + 1 : oldLine, oldCount,
      newStart: newCount > 0 ? newLine + 1 : newLine, newCount,
    };
    oldLine += oldCount;
    newLine += newCount;
    if (lines.every((line) => line.kind === 'context')) continue;
    const print = fingerprintOf(lines);
    // The same code twice in one place: an Ok for one must not count for the other.
    const twin = `${place.oldStart} ${print}`;
    const occurrence = seen.get(twin) ?? 0;
    seen.set(twin, occurrence + 1);
    const fingerprint = occurrence === 0 ? print : hash(print, occurrence);
    const names = to ? [to.label] : from.map(({ label }) => label);
    blocks.push({
      id: hash(path, oldBlob, place.oldStart, fingerprint),
      path, kind: 'code', change: changeOf(lines), label: listNames(names), ...place,
      lines: numbered({ ...place, lines }), fingerprint, oldBlob, newBlob, inNewFile: false,
    });
  }
  return blocks.length > 1 || raw.hunks.length > 1 ? blocks : null;
}

/** `oldText`: the old version, one character per byte; needed only for notebooks, rewritten files and whole functions. */
export function buildFile(raw: RawFile, disk: FileOnDisk, oldText: string | null = null): FileChange {
  const path = raw.deleted ? raw.oldPath : raw.newPath;
  const context = { path, oldBlob: raw.oldBlob, newBlob: raw.newBlob };
  const note = metaNote(raw, disk.isLarge ?? false);
  const blocks: Block[] = note ? [metaBlock(raw, context, note)] : [];
  const cells = isNotebook(path) ? notebookBlocks(raw, context, oldText) : null;
  const rewritten = isRewritten(raw, disk.text) ? rewrittenBlocks(raw, context, oldText) : null;
  if (cells ?? rewritten) blocks.push(...(cells ?? rewritten)!);
  else if (raw.added) blocks.push(...raw.hunks.flatMap((hunk) => newFileBlocks(hunk, context)));
  else if (raw.hunks.length > 0) {
    const nameOf = hunkNamer(path, raw.deleted ? null : disk.text?.split('\n') ?? null);
    const pieces = oldText === null || raw.deleted || isNotebook(path) ? null : functionPieces(path, raw, oldText);
    if (pieces) blocks.push(...pieceBlocks(pieces, context, nameOf));
    else blocks.push(...raw.hunks.flatMap(splitHunk).map((hunk) => hunkBlock(hunk, context, nameOf)));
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
