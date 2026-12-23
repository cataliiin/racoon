import { createHash } from 'node:crypto';
import { decodeBytes, type RawFile, type RawHunk, type RawLine } from './parseDiff.ts';
import { enclosingLabel, splitNewFile } from './symbols.ts';
import type { Block, ChangeKind, DiffLine, FileChange, FileStatus } from './types.ts';

const GENERATED =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock|packages\.lock\.json)$|\.min\.(?:js|css)$|\.(?:js|css)\.map$|\.snap$/;

function hash(...parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

function fingerprintOf(lines: readonly RawLine[]): string {
  return hash(...lines.map((line) => `${line.kind[0]}${line.noNewline ? '\\' : ' '}${line.raw}`));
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

/** Names every declaration changed in a hunk; nearby ones can share it. */
function hunkLabel(path: string, lines: readonly DiffLine[], above: readonly string[]): string | null {
  const labels = new Set<string>();
  lines.forEach((line, index) => {
    if (line.kind === 'context' || (index > 0 && lines[index - 1]!.kind !== 'context')) return;
    const before = lines.slice(0, index).filter((other) => other.kind !== 'removed');
    // What follows helps when only a comment above a declaration was changed.
    const changed = lines.slice(index).map((other) => other.text);
    const label = enclosingLabel(path, [...above, ...before.map((other) => other.text)], changed);
    if (label) labels.add(label);
  });
  return labels.size > 0 ? [...labels].join(', ') : null;
}

function hunkBlock(hunk: RawHunk, context: Context, fileLines: readonly string[] | null): Block {
  const { path, oldBlob, newBlob } = context;
  const lines = numbered(hunk);
  const fingerprint = fingerprintOf(hunk.lines);
  return {
    id: hash(path, oldBlob, hunk.oldStart, fingerprint),
    path, kind: 'code', change: changeOf(hunk.lines),
    label: hunkLabel(path, lines, fileLines?.slice(0, Math.max(0, hunk.newStart - 1)) ?? []),
    oldStart: hunk.oldStart, oldCount: hunk.oldCount,
    newStart: hunk.newStart, newCount: hunk.newCount,
    lines, fingerprint, oldBlob, newBlob, inNewFile: false,
  };
}

function newFileBlocks(hunk: RawHunk, context: Context): Block[] {
  const { path, oldBlob, newBlob } = context;
  const lines = numbered(hunk);
  const seen = new Map<string, number>();
  const segments = splitNewFile(path, lines.map((line) => line.text));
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
function metaNote(raw: RawFile): string | null {
  const notes: string[] = [];
  if (raw.renamed) notes.push(`Renamed from ${raw.oldPath}`);
  if (raw.oldMode && raw.newMode) notes.push(`Permissions: ${raw.oldMode} → ${raw.newMode}`);
  if (raw.added && raw.newMode !== '100644') notes.push(`New special file (mode ${raw.newMode})`);
  if (raw.binary) {
    notes.push(
      raw.added ? 'New binary file' : raw.deleted ? 'Binary file deleted' : 'Binary file changed',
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
}

export function buildFile(raw: RawFile, disk: FileOnDisk): FileChange {
  const path = raw.deleted ? raw.oldPath : raw.newPath;
  const context = { path, oldBlob: raw.oldBlob, newBlob: raw.newBlob };
  const fileLines = disk.text?.split('\n') ?? null;
  const note = metaNote(raw);
  const blocks: Block[] = note ? [metaBlock(raw, context, note)] : [];
  for (const hunk of raw.hunks) {
    if (raw.added) blocks.push(...newFileBlocks(hunk, context));
    else blocks.push(hunkBlock(hunk, context, raw.deleted ? null : fileLines));
  }
  const status: FileStatus = raw.added ? 'added' : raw.deleted ? 'deleted' : 'modified';
  return {
    path, status, blocks,
    ...(raw.renamed && { oldPath: raw.oldPath }),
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
