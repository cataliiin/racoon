import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { CONTEXT_LINES, contextAround } from '../core/contextLines.ts';
import { isTable, readTable, type Table, tableChange } from '../core/csv.ts';
import { fileParts } from '../core/extend.ts';
import { highlightLines, type Token } from '../core/highlight.ts';
import { type Document, documentChange, isMarkdown, readMarkdown } from '../core/markdown.ts';
import { readArchive } from '../core/archives.ts';
import { readFont } from '../core/fonts.ts';
import { hasAacSound, type MediaKind, mediaType } from '../core/media.ts';
import { lineRange, type MessagePart } from '../core/message.ts';
import { type CellChange, cellChange, cellSource, isCell, isNotebook, notebookLanguage } from '../core/notebook.ts';
import { allBlocks, type Anchor, type Block, currentCode, type DiffLine, type FileChange, type Thread, wholeBlock } from '../core/types.ts';
import { isOnePiece } from '../core/onePiece.ts';
import { areInPlace } from '../core/placeBlocks.ts';
import { compareLines } from '../core/proposal.ts';
import { linesSince } from '../core/since.ts';
import { markChangedWords, type Range } from '../core/wordDiff.ts';
import { readBlob, readOldFile } from '../git/snapshot.ts';
import type { CodeView } from '../shared/codeView.ts';
import type {
  Around, BlockView, FileView, FilterView, LineView, PanelState, PartView, MediaData, RecapState, Span, ThreadView,
} from '../shared/protocol.ts';
import type { News, RevertedBlock, ReviewSession } from './session.ts';

const CHANGE = { added: 'new code', modified: 'modified', removed: 'deleted code' } as const;

export function placeOf(block: Block): string {
  if (block.kind === 'meta') return '';
  return block.newCount > 0
    ? lineRange(block.newStart, block.newCount)
    : `${lineRange(block.oldStart, block.oldCount)} of the old version`;
}

const MEDIA_TITLES: Record<MediaKind | 'other', string> = { image: 'Image', audio: 'Audio', video: 'Video', font: 'Font', archive: 'Archive', other: 'File' };

export function titleOf(block: Block): string {
  if (block.kind === 'meta' && !block.label) return MEDIA_TITLES[mediaType(block.path)?.kind ?? 'other'];
  if (block.label) return block.label;
  const place = placeOf(block);
  return place.charAt(0).toUpperCase() + place.slice(1);
}

/**
 * From the whole block: the lines shown depend on how much context the user wants.
 * Around added code it is what was there without it; blank lines alone are nothing to start from.
 */
function oldCode({ lines }: Block): string | null {
  const old = lines.filter((line) => line.kind !== 'added');
  if (!old.some((line) => line.kind === 'removed' || line.text.trim() !== '')) return null;
  return old.map((line) => line.text).join('\n').replaceAll('\r', '');
}

export function changeOf(block: Block): string {
  return CHANGE[block.change];
}

interface RevertWords { readonly action: string; readonly done: string; readonly undo: string }

// The code may be anyone's, the user's too, so the words are about the change itself.
const REVERT: RevertWords = {
  action: 'Revert change', done: 'Change reverted', undo: 'Bring change back',
};
const REVERT_OWN: RevertWords = {
  action: 'Revert all, my edit too', done: 'All reverted', undo: 'Bring all back',
};

/** What putting the old code back is called for a block, before and after. */
export function revertWords(own: boolean): RevertWords {
  return own ? REVERT_OWN : REVERT;
}

/** What a file that is read as a whole is called, and what taking its change back is called. */
export function pieceWords(file: FileChange): { readonly name: string; readonly action: string; readonly done: string } {
  return file.status === 'added' ? { name: 'New file', action: 'Delete file', done: 'File deleted' }
    : { name: 'Rewritten file', action: 'Revert file', done: 'File reverted' };
}

/** The way VS Code writes the names of commands. */
export function titleCase(text: string): string {
  return text.replace(/(^| )\p{L}/gu, (letter) => letter.toUpperCase());
}

type Colors = readonly (readonly Token[])[] | null;

/** Colors and structure of whole files; a hunk alone may start inside a comment or string. */
export class Highlighter {
  readonly #colors = new Map<string, Colors>();
  readonly #documents = new Map<string, Document | null>();
  readonly #languages = new Map<string, string | null>();
  readonly #tables = new Map<string, Table | 'damaged' | null>();

  colors(session: ReviewSession, file: FileChange): Promise<{ before: Colors; after: Colors }> {
    return this.#both(session, file, this.#colors, (name, code) => highlightLines(name, code.replaceAll('\r\n', '\n')));
  }

  documents(session: ReviewSession, file: FileChange): Promise<{ before: Document | null; after: Document | null }> {
    return this.#both(session, file, this.#documents, (_, source) => readMarkdown(source));
  }

  async language(session: ReviewSession, file: FileChange): Promise<string> {
    const { before, after } = await this.#both(session, file, this.#languages, (_, source) => notebookLanguage(source));
    return after ?? before ?? 'txt';
  }

  tables(session: ReviewSession, file: FileChange): Promise<{ before: Table | 'damaged' | null; after: Table | 'damaged' | null }> {
    return this.#both(session, file, this.#tables, (name, source) => readTable(name, source) ?? 'damaged');
  }

  async #both<T>(
    session: ReviewSession, file: FileChange, cache: Map<string, T | null>, parse: (name: string, text: string) => T | null,
  ): Promise<{ before: T | null; after: T | null }> {
    const { root } = session.repository;
    const cached = async (name: string, blob: string, read: () => Promise<string | null>) => {
      const key = `${name}\0${blob}`;
      if (!cache.has(key)) {
        const text = await read();
        // Written again since it was compared: what is here now is not this version.
        if (text !== null && blob === file.newBlob && !areInPlace(file.blocks, text.split('\n'))) return null;
        if (cache.size > 40) cache.clear();
        cache.set(key, text === null ? null : parse(name, text));
      }
      return cache.get(key) ?? null;
    };
    const [before, after] = await Promise.all([
      cached(file.oldPath ?? file.path, file.oldBlob, () => readBlob(root, file.oldBlob)),
      cached(file.path, file.newBlob, async () =>
        file.readable ? readFile(path.join(root, file.path), 'utf8').catch(() => null) : null,
      ),
    ]);
    return { before, after };
  }
}

function spansOf(text: string, tokens: readonly Token[] | undefined, mark: Range | undefined): Span[] {
  // The file may have changed since: wrong colors are worse than none.
  const usable = tokens && tokens.map(([part]) => part).join('') === text ? tokens : [[text, ''] as const];
  const spans: Span[] = [];
  let position = 0;
  for (const [part, style] of usable) {
    const end = position + part.length;
    const from = Math.min(Math.max(mark?.[0] ?? end, position), end);
    const to = Math.min(Math.max(mark?.[1] ?? end, from), end);
    const pieces: Span[] = [
      [part.slice(0, from - position), style, false],
      [part.slice(from - position, to - position), style, true],
      [part.slice(to - position), style, false],
    ];
    spans.push(...pieces.filter(([piece]) => piece !== ''));
    position = end;
  }
  return spans;
}

function linesOf(source: readonly DiffLine[], before: Colors, after: Colors): LineView[] {
  // Line endings are only worth showing when they are part of the change.
  const uniform = source.every((line) => line.text.endsWith('\r'));
  const lines = source.map((line) => (uniform ? { ...line, text: line.text.slice(0, -1) } : line));
  const marks = markChangedWords(lines);
  return lines.map((line, index) => {
    const tokens =
      line.kind === 'removed' ? before?.[line.oldNo! - 1] : after?.[line.newNo! - 1];
    return {
      kind: line.kind,
      oldNo: line.oldNo ?? null,
      newNo: line.newNo ?? null,
      spans: spansOf(line.text, tokens, marks.get(index)),
    };
  });
}

function withoutCarriageReturns(lines: readonly string[]): string {
  return lines.map((line) => line.replace(/\r$/, '')).join('\n');
}

/** Leaves out long runs of unchanged lines: the block itself is right next to them. */
function shorten(lines: readonly LineView[], context: number): LineView[] {
  const near = lines.map((_, index) =>
    lines.slice(Math.max(0, index - context), index + context + 1).some((line) => line.kind !== 'context'));
  const result: LineView[] = [];
  for (let i = 0; i < lines.length; i++) {
    let end = i;
    while (end < lines.length && !near[end]) end++;
    if (end - i > 1) {
      result.push({ kind: 'gap', oldNo: null, newNo: null, spans: [[`⋯ ${end - i} unchanged lines`, '', false]] });
      i = end - 1;
    } else result.push(lines[i]!);
  }
  return result;
}

/** What the user's version changes in the block it was written over. */
export function proposalLines({ track, origin, code }: Thread, context = 3): LineView[] | null {
  if (code === undefined) return null;
  if (code === '') return [];
  const before = withoutCarriageReturns(origin.code);
  const lines = linesOf(
    compareLines(origin.code.length > 0 ? before.split('\n') : [], code.replaceAll('\r', '').split('\n')),
    highlightLines(track.path, before),
    highlightLines(track.path, code.replaceAll('\r', '')),
  );
  const shift = Math.max(origin.newStart, 1) - 1;
  return shorten(lines.map((line) => ({
    ...line,
    oldNo: line.oldNo === null ? null : line.oldNo + shift,
    newNo: line.newNo === null ? null : line.newNo + shift,
  })), context);
}

/** What was commented on, the way it is seen: a cell as its code, not as it is saved. */
function readableCode(origin: Anchor): readonly string[] {
  const code = origin.code.length > 0 ? origin.code : origin.removed;
  return (isCell(origin) && cellSource(code)) || code;
}

/** Why a block is back in the review; empty when it is not. */
export function newsText(news: News | null): string {
  return news === null ? '' : news.after === 'comment' ? 'changed after your comment' : 'changed after Ok';
}

/** The way it starts a line of its own. */
export function sentence(text: string): string {
  return text && `${text[0]!.toUpperCase()}${text.slice(1)}`;
}

/** The same for all that is decided together: an answer to a comment counts more than the rest. */
export function newsAbout(session: ReviewSession, blocks: readonly Block[]): string {
  const found = blocks.map((block) => session.newsOf(block)).filter((news) => news !== null);
  return newsText(found.find(({ after }) => after === 'comment') ?? found[0] ?? null);
}

/** The open requests of the last messages, in a few words; null when there are none. */
export function requestsText(session: ReviewSession): string | null {
  const { changed, total } = session.requests;
  return total === 0 ? null : `${changed} of ${plural(total, 'open request')} changed`;
}

function threadView(session: ReviewSession, thread: Thread): ThreadView {
  const { origin } = thread;
  const where = session.whereabouts(thread);
  return {
    id: thread.id,
    state: thread.state,
    comment: thread.comment,
    code: proposalLines(thread),
    text: thread.code?.replaceAll('\r', '') ?? null,
    outside: thread.outside ?? [],
    outsideFits: session.outsideOf(thread.id).length === (thread.outside?.length ?? 0),
    own: thread.own ?? false,
    changed: session.changedSince(thread),
    number: thread.state === 'sent' ? thread.number ?? null : null,
    earlier: thread.earlier ?? [],
    oldCode: withoutCarriageReturns(readableCode(origin)),
    // Lines of an earlier version would only mislead.
    place: where ? (origin.label ?? '') : [origin.label, lineRange(origin.newStart, origin.newCount)].filter(Boolean).join(' · '),
    where: where && { text: where.shown, canOpen: where.present },
  };
}

/** A block that left the project; it stays in sight, to be brought back. */
function revertedView({ id, block, kind, own }: RevertedBlock): BlockView {
  const { done, undo } = revertWords(own);
  const cell = cellChange(block);
  const lines = cell?.lines ?? block.lines;
  return {
    id, news: null, title: titleOf(block), place: '', change: changeOf(block), status: 'ok', note: null, edited: null,
    added: lines.filter((line) => line.kind === 'added').length,
    removed: lines.filter((line) => line.kind === 'removed').length,
    lines: linesOf(lines, null, null), preview: null, cell, code: '', oldCode: null, firstLine: 0, version: '',
    revert: null, reverted: { done, undo }, canPropose: false, canOpen: kind !== 'deleted', threads: [],
  };
}

async function fileLines(session: ReviewSession, block: Block): Promise<string[]> {
  const text = await readFile(path.join(session.repository.root, block.path), 'utf8').catch(() => '');
  return text.replace(/^\ufeff/, '').replaceAll('\r', '').split('\n');
}

/** The first line of the block in the file, from 0. */
function startOf(block: Block): number {
  return block.newCount === 0 ? block.newStart : block.newStart - 1;
}

/** Lines right above and below a block. Null when the block is no longer there. */
export async function linesAround(session: ReviewSession, block: Block, above: number, below: number): Promise<Around | null> {
  const lines = await fileLines(session, block);
  if (lines.at(-1) === '') lines.pop();
  const start = startOf(block);
  const end = start + block.newCount;
  const code = currentCode(block).map((line) => line.replace(/^\ufeff/, '').replace(/\r$/, ''));
  if (lines.slice(start, end).join('\n') !== code.join('\n')) return null;
  return {
    above: lines.slice(Math.max(0, start - above), start), below: lines.slice(end, end + below),
    first: start + 1, total: lines.length, parts: fileParts(block.path, lines), version: block.newBlob,
  };
}

/** Colors for code that is still being written, seen in its place in the file, maybe with lines around it. */
export async function colorsOf(
  session: ReviewSession, block: Block, code: string, above = 0, below = 0,
): Promise<[string, string][][]> {
  const lines = await fileLines(session, block);
  const start = Math.max(0, startOf(block) - above);
  const written = code.split('\n');
  lines.splice(start, above + block.newCount + below, ...written);
  const tokens = highlightLines(block.path, lines.join('\n'))?.slice(start, start + written.length) ?? [];
  return tokens.map((line) => line.map(([part, style]) => [part, style]));
}

/** Images saved as text, such as SVG, have a preview on top of their code. */
function versionsOf(file: FileChange): FileView['media'] {
  const media = mediaType(file.path);
  if (!media || (!wholeBlock(file) && media.type !== 'image/svg+xml')) return null;
  return { kind: media.kind, version: `${file.oldBlob}:${file.newBlob}`, old: file.status !== 'added', new: file.status !== 'deleted' };
}

const MAX_BYTES: Record<MediaKind, number> = { image: 20_000_000, audio: 50_000_000, video: 50_000_000, font: 20_000_000, archive: 50_000_000 };

/** Both versions of a file, ready to be shown by a page that cannot read files. */
export async function mediaOf(
  session: ReviewSession, name: string,
): Promise<{ old: MediaData | null; new: MediaData | null }> {
  const file = session.findFile(name);
  const versions = file && versionsOf(file);
  const media = mediaType(name);
  if (!versions || !media) return { old: null, new: null };
  const limit = MAX_BYTES[media.kind];
  const { root } = session.repository;
  const target = path.join(root, file.path);
  const packed = (content: Buffer): MediaData => ({
    bytes: content.length,
    url: content.length > limit || media.kind === 'archive' ? null : `data:${media.type};base64,${content.toString('base64')}`,
    ...(media.type === 'video/mp4' && hasAacSound(content) && { aac: true }),
    ...(media.kind === 'font' && content.length <= limit && { font: readFont(content) }),
    ...(media.kind === 'archive' && content.length <= limit && { files: readArchive(content) }),
  });
  const [before, after] = await Promise.all([
    versions.old ? readOldFile(root, session.snapshot.base, file.oldPath ?? file.path).catch(() => null) : null,
    // A link could lead out of the project.
    versions.new ? lstat(target).then((info) => !info.isFile() ? null
      : info.size > limit ? { bytes: info.size, url: null } : readFile(target).then(packed)).catch(() => null) : null,
  ]);
  return { old: before && packed(before.content), new: after };
}

/** Lines the panel can show for one file and still move freely. */
const MAX_LINES = 20_000;

async function fileView(
  session: ReviewSession, highlighter: Highlighter, file: FileChange, context: number,
): Promise<FileView> {
  const { before, after } = await highlighter.colors(session, file);
  // Only wider blocks need more than what they already have.
  const news = new Map(file.blocks.map((block) => [block.id, session.newsOf(block)]));
  const compared = [...news.values()].some((item) => item?.from && !item.from.inNewFile);
  const old = context > CONTEXT_LINES || compared ? await readBlob(session.repository.root, file.oldBlob) : null;
  const oldLines = old ? old.split('\n') : [];
  const documents = isMarkdown(file.path) ? await highlighter.documents(session, file) : null;
  const tables = isTable(file.path) ? await highlighter.tables(session, file) : null;
  const previewOf = (lines: readonly DiffLine[]): BlockView['preview'] => {
    if (documents) return documentChange(documents.before ?? [], documents.after ?? [], lines);
    if (!tables || tables.before === 'damaged' || tables.after === 'damaged') return null;
    return tableChange(tables.before, tables.after, lines);
  };
  const newsView = (block: Block): BlockView['news'] => {
    const item = news.get(block.id);
    if (!item) return null;
    const since = item.from && block.lines.length <= MAX_LINES ? linesSince(item.from, block, file, oldLines) : null;
    if (!since) return { text: sentence(newsText(item)), lines: null };
    const lines = linesOf(since.lines, highlightLines(file.path, withoutCarriageReturns(since.before)), after);
    // The numbers of a version that is gone would only mislead.
    return { text: sentence(newsText(item)), lines: shorten(lines.map((line) => ({ ...line, oldNo: null })), Math.max(context, CONTEXT_LINES)) };
  };
  let room = MAX_LINES;
  const shownLines = (block: Block): Pick<BlockView, 'lines' | 'preview'> => {
    if (block.lines.length > room) {
      const hidden = block.lines.length - room;
      const lines = linesOf(block.lines.slice(0, room), before, after);
      room = 0;
      const text = `⋯ ${hidden} more ${hidden === 1 ? 'line' : 'lines'}, too many to show here. Open the file in the editor to read them.`;
      return { lines: [...lines, { kind: 'gap', oldNo: null, newNo: null, spans: [[text, '', false]] }], preview: null };
    }
    room -= block.lines.length;
    // A section is shown whole, so that the file can be read from top to bottom.
    const { above, lines, below } = file.rewritten ? { above: [], lines: block.lines, below: [] }
      : contextAround(block, file.blocks, oldLines, context);
    return {
      lines: [above, lines, below].flatMap((part) => linesOf(part, before, after)),
      preview: lines.length > 0 ? previewOf([...above, ...lines, ...below]) : null,
    };
  };
  const language = isNotebook(file.path) ? await highlighter.language(session, file) : '';
  const cellLines = (cell: CellChange): Pick<BlockView, 'lines' | 'preview' | 'added' | 'removed' | 'place'> => {
    const { lines, kind, run } = cell;
    const [old, now] = (['added', 'removed'] as const).map((other) => lines.filter((line) => line.kind !== other).map(({ text }) => text).join('\n')) as [string, string];
    const name = `cell.${kind === 'Markdown' ? 'md' : kind === 'Code' ? language : 'txt'}`;
    return {
      lines: linesOf(lines, highlightLines(name, old), highlightLines(name, now)),
      preview: kind === 'Markdown' ? documentChange(readMarkdown(old), readMarkdown(now), lines) : null,
      added: lines.filter((line) => line.kind === 'added').length,
      removed: lines.filter((line) => line.kind === 'removed').length,
      place: [kind, run].filter(Boolean).join(' · '),
    };
  };
  const blocks = file.blocks.map((block): BlockView => {
    const cell = cellChange(block);
    return {
    id: block.id,
    news: newsView(block),
    title: titleOf(block),
    place: block.label ? placeOf(block) : '',
    change: changeOf(block),
    status: session.status(block),
    // The preview tells more than that it is a binary file.
    note: (mediaType(file.path) ? block.note?.split(' · ').filter((note) => !/inary file|too large to show/.test(note)).join(' · ') : block.note) || null,
    edited: session.isOwn(block) ? { before: session.ownOf(block)?.edit?.change.added.join('\n').replaceAll('\r', '') ?? null } : null,
    added: block.lines.filter((line) => line.kind === 'added').length,
    removed: block.lines.filter((line) => line.kind === 'removed').length,
    cell,
    ...(cell ? cellLines(cell) : shownLines(block)),
    code: currentCode(block).join('\n').replaceAll('\r', ''),
    oldCode: oldCode(block),
    firstLine: block.newCount === 0 ? block.newStart + 1 : block.newStart,
    version: block.newBlob,
    revert: session.canRevert(block) ? (isOnePiece(file) ? pieceWords(file).action : revertWords(session.isOwn(block)).action) : null,
    reverted: null,
    canPropose: file.editable && block.kind === 'code' && !cell,
    canOpen: file.status !== 'deleted',
    threads: session.threadsOf(block).map((thread) => threadView(session, thread)),
    };
  });
  // Where they were: before the first block that is further down.
  for (const item of session.reverted(file.path)) {
    const index = file.blocks.findIndex((block) => block.newStart > item.line);
    const next = blocks.findIndex(({ id }) => id === file.blocks[index]?.id);
    blocks.splice(next === -1 ? blocks.length : next, 0, revertedView(item));
  }
  return {
    path: file.path,
    note:
      file.status === 'added' ? 'new file'
      : file.status === 'deleted' ? 'deleted file'
      : file.rewritten ? ['rewritten file', file.oldPath && `renamed from ${file.oldPath}`].filter(Boolean).join(', ')
      : file.oldPath ? `renamed from ${file.oldPath}`
      : null,
    blocks,
    comments: session.fileThreads(file.path).map((thread) => threadView(session, thread)),
    // A second comment about the same thing would only be confusing.
    canComment: !session.isFileOk(file.path) && !wholeBlock(file),
    whole: wholeBlock(file) !== null,
    onePiece: !isOnePiece(file) ? null : file.rewritten ? 'rewritten' : 'new',
    media: versionsOf(file),
    loose: session.looseThreads(file.path).map((thread) => threadView(session, thread)),
  };
}

/** Paths shown in the list: changed files, then those with comments or reverted blocks only. */
export function listedPaths(session: ReviewSession): string[] {
  const changed = session.snapshot.files.map((file) => file.path);
  const commented = [...session.fileThreads(), ...session.looseThreads()].map((thread) => thread.track.path);
  const reverted = session.reverted().map(({ block }) => block.path);
  return [...new Set([...changed, ...commented, ...reverted])];
}

export function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

/** How much there is among some blocks: a file that is decided as a whole is a file, not a block. */
export function amountOf(session: ReviewSession, blocks: readonly Block[]): string {
  const files = new Set<string>();
  let count = 0;
  for (const block of blocks) {
    const file = session.findFile(block.path);
    if (file && (isOnePiece(file) || wholeBlock(file))) files.add(block.path);
    else count += 1;
  }
  return [count > 0 && plural(count, 'block'), files.size > 0 && plural(files.size, 'file')].filter(Boolean).join(' and ') || '0 blocks';
}

/** What happened to a file as a whole; empty when only some of its lines changed. */
export function fileChangeOf(file: FileChange): string {
  if (isOnePiece(file)) return pieceWords(file).name.toLowerCase();
  const whole = wholeBlock(file);
  if (!whole) return file.status === 'added' ? 'new file' : file.status === 'deleted' ? 'deleted file' : file.oldPath ? 'renamed' : '';
  if (file.oldPath) return 'renamed';
  const kind = titleOf(whole).toLowerCase();
  if (file.status === 'modified' && kind === 'file' && whole.note?.startsWith('Permissions')) return 'permissions changed';
  return `${{ added: 'new', deleted: 'deleted', modified: 'changed' }[file.status]} ${kind}`;
}

/** What the filter does to the list; null when there is none. */
export function filterView(session: ReviewSession): FilterView | null {
  if (session.filter.size === 0) return null;
  const left = (paths: readonly string[]) => paths.flatMap((path) => session.findFile(path)?.blocks ?? [])
    .filter((block) => session.pieceStatus(block) !== 'ok');
  const paths = listedPaths(session);
  const hidden = left(paths.filter((path) => !session.isShown(path)));
  return {
    label: session.categories.filter(({ id }) => session.filter.has(id)).map(({ name }) => name).join(' + '),
    left: session.progress(left(paths.filter((path) => session.isShown(path)))).total,
    hidden: hidden.length > 0 ? amountOf(session, hidden) : null,
  };
}

export function restHidden(hidden: string | null): string {
  return hidden === null ? 'the rest is Ok' : `${hidden} hidden`;
}

/** Said once every block is Ok; null before that. */
export function finishedText(session: ReviewSession): string | null {
  const { done, total } = session.progress();
  if (total === 0 || done < total) return null;
  // On blocks there can be none: they would not be Ok.
  const left = session.looseThreads().length + session.fileThreads().filter((thread) => thread.state === 'draft').length;
  return left === 0 ? '✓ Everything is Ok.' : `✓ All code is Ok · ${plural(left, 'comment')} left`;
}

/** Something in the file waits for the user. */
export function isOpen(session: ReviewSession, path: string): boolean {
  const blocks = session.findFile(path)?.blocks ?? [];
  return blocks.some((block) => session.status(block) !== 'ok') ||
    // Without a block to read there may still be a comment to send or to look at.
    (blocks.length === 0 && session.reverted(path).length === 0) ||
    session.looseThreads(path).length > 0 ||
    session.fileThreads(path).some((thread) => thread.state === 'draft');
}

/** The file before or after this one, and the block to start from. Files where all is OK count only if asked for. */
export function fileNextTo(
  session: ReviewSession, path: string | null, by: 1 | -1, withOk: boolean,
): { path: string; blockId?: string } | null {
  const paths = listedPaths(session);
  const index = paths.indexOf(path ?? '');
  const others = by === 1 ? paths.slice(index + 1) : paths.slice(0, Math.max(index, 0)).reverse();
  // From a file the filter hides, either way leads to those it shows.
  if (path !== null && !session.isShown(path)) others.push(...(by === 1 ? paths : paths.toReversed()));
  const next = others.find((other) => session.isShown(other) && (withOk || isOpen(session, other)));
  if (next === undefined) return null;
  const file = session.findFile(next);
  const blocks = file ? session.stopsIn(file, withOk) : [];
  const block = by === 1 ? blocks[0] : blocks.at(-1);
  return { path: next, ...(block && { blockId: block.id }) };
}

export async function panelState(
  session: ReviewSession,
  highlighter: Highlighter,
  path: string | null,
  /** Unchanged lines to show around each change. */
  context = CONTEXT_LINES,
  /** Previous and next stop at what is OK too. */
  withOk = false,
  codeView: CodeView = 'changes',
  preview = false,
): Promise<PanelState> {
  const all = listedPaths(session);
  const paths = all.filter((other) => session.isShown(other));
  // A file opened before the filter, or from a comment, stays: only the way to others changes.
  const shown = path !== null && all.includes(path) ? path : (paths[0] ?? null);
  const file = shown === null ? undefined : session.findFile(shown);
  const view =
    file ? await fileView(session, highlighter, file, context)
    : shown !== null ? {
        path: shown, note: 'no changes now', blocks: session.reverted(shown).map(revertedView), canComment: false, whole: false, onePiece: null, media: null,
        comments: session.fileThreads(shown).map((thread) => threadView(session, thread)),
        loose: session.looseThreads(shown).map((thread) => threadView(session, thread)),
      }
    : null;
  return {
    scope: session.scopeLabel,
    error: session.error,
    ...session.progress(),
    finished: finishedText(session),
    drafts: session.drafts.length,
    fileIndex: shown === null ? 0 : paths.indexOf(shown),
    fileCount: paths.length,
    filter: filterView(session),
    hasPrevious: fileNextTo(session, shown, -1, withOk) !== null,
    nextFile: fileNextTo(session, shown, 1, withOk)?.path ?? null,
    withOk,
    hasAnswers: session.nextAnswer() !== undefined,
    view: codeView,
    preview,
    file: view,
  };
}

/** One side of the user's change, whole, with the lines that differ marked. */
function sideOf(thread: Thread, role: 'current' | 'proposed'): LineView[] {
  const other = role === 'current' ? 'added' : 'removed';
  return (proposalLines(thread, Infinity) ?? []).filter((line) => line.kind !== other)
    .map((line) => ({ ...line, oldNo: null, newNo: null }));
}

function sameText(some: readonly LineView[], others: readonly LineView[]): boolean {
  const text = (lines: readonly LineView[]) => lines.map(({ spans }) => spans.map(([piece]) => piece).join('')).join('\n');
  return text(some) === text(others);
}

/** The parts of the message, with the code of a comment marked where its proposal differs. */
function partViews(parts: readonly MessagePart[], threads: readonly Thread[]): PartView[] {
  let thread: Thread | undefined;
  return parts.map((part) => {
    if (part.kind === 'heading') thread = threads.find(({ id }) => id === part.threadId);
    const view = partView(part);
    if (view.kind !== 'code' || !thread || (view.role !== 'current' && view.role !== 'proposed')) return view;
    const marked = sideOf(thread, view.role);
    // The current code may be newer than the one the proposal was written over.
    return sameText(marked, view.lines) ? { ...view, lines: marked } : view;
  });
}

function partView(part: MessagePart): PartView {
  if (part.kind !== 'code') return part;
  const { title, code, path, role, diff } = part;
  const lines = code.replaceAll('\r', '').split('\n');
  const view = (kind: LineView['kind'], spans: readonly Span[]): LineView => ({ kind, oldNo: null, newNo: null, spans });
  if (!diff) {
    const colors = highlightLines(path, lines.join('\n'));
    return { kind: 'code', title, role, lines: lines.map((text, index) => view('context', spansOf(text, colors?.[index], undefined))) };
  }
  // The sign stays in front of each line, as in the text, but it is not a part of the code.
  const kinds = lines.map((text) => (text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : text.startsWith('@@') ? 'gap' : 'context'));
  const texts = lines.map((text, index) => (kinds[index] === 'gap' ? '' : text.slice(1)));
  const colors = highlightLines(path, texts.join('\n'));
  const marks = markChangedWords(texts.map((text, index) => ({ text, kind: kinds[index] === 'gap' ? 'context' : kinds[index]! }) as DiffLine));
  return {
    kind: 'code',
    title,
    role,
    lines: lines.map((text, index) => (kinds[index] === 'gap' ? view('gap', [[text, '', false]])
      : view(kinds[index]!, [[text.slice(0, 1), '', false], ...spansOf(texts[index]!, colors?.[index], marks.get(index))]))),
  };
}

export function recapState(session: ReviewSession): RecapState {
  const { form, lastSent } = session;
  const empty = session.leaving.length === 0 && form.note.trim() === '';
  const unread = allBlocks(session.snapshot).filter((block) => session.status(block) === 'needs_review');
  return {
    error: session.error,
    note: form.note,
    keepNote: session.keepNote,
    code: form.code,
    verified: form.verified,
    reply: form.reply,
    items: session.outgoing().map(({ thread, block, own, anchor }) => {
      const kind = anchor.kind === 'file' ? 'file' : block ? 'block' : 'loose';
      const place = lineRange(anchor.newStart, anchor.newCount);
      return {
        id: thread.id,
        kind,
        path: anchor.path,
        title: kind === 'file' ? 'Whole file' : block ? titleOf(block) : (anchor.label ?? place),
        place: kind === 'file' || !anchor.label ? '' : place,
        blockId: block?.id ?? null,
        comment: thread.comment,
        hasCode: thread.code !== undefined,
        outside: thread.outside?.length ?? 0,
        own,
        changed: kind === 'block' && session.changedSince(thread),
        held: thread.held ?? false,
        canPropose: block?.kind === 'code' && !isCell(block) && (session.findFile(block.path)?.editable ?? false),
        canOpen: kind !== 'loose' || (session.whereabouts(thread)?.present ?? false),
      };
    }),
    unanswered: [...session.unanswered, ...session.unsettled].map((thread) => ({
      id: thread.id,
      place: [thread.track.path, thread.track.label].filter(Boolean).join(' · '),
      comment: thread.comment.trim() || 'Your proposed code',
      news: session.whereabouts(thread)?.shown ?? 'still unchanged',
    })),
    toReview: unread.length > 0 ? amountOf(session, unread) : null,
    message: empty ? '' : session.preview(),
    parts: empty ? [] : partViews(session.previewParts(), session.leaving),
    later: partViews(session.laterParts(), session.drafts),
    last: lastSent ? { ...lastSent, canTakeBack: session.canTakeBack } : null,
  };
}
