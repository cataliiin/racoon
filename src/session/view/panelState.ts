import { CONTEXT_LINES, contextAround } from '../../core/diff/contextLines.ts';
import { isOnePiece } from '../../core/blocks/onePiece.ts';
import { isTable, tableChange } from '../../core/formats/csv.ts';
import { highlightLines } from '../../core/formats/highlight.ts';
import { documentChange, isMarkdown, readMarkdown } from '../../core/formats/markdown.ts';
import { mediaType } from '../../core/formats/media.ts';
import { type CellChange, cellChange, isNotebook } from '../../core/formats/notebook.ts';
import { linesSince } from '../../core/review/since.ts';
import { type Block, currentCode, type DiffLine, type FileChange, type Thread, wholeBlock } from '../../core/types.ts';
import type { RevertedBlock } from '../reverts.ts';
import type { ReviewSession } from '../session.ts';
import { fileNextTo, filterView, listedPaths } from './files.ts';
import type { Highlighter } from './highlighter.ts';
import { linesOf, proposalLines, readableCode, shorten, withoutCarriageReturns } from './lines.ts';
import { versionsOf } from './media.ts';
import { changeOf, commentSubject, finishedText, newsText, partOf, pieceWords, placeOf, revertWords, sentence, subjectOf, titleOf } from './words.ts';
import type { CodeView } from '../../shared/codeView.ts';
import type { BlockView, FileView, PanelState, ThreadView } from '../../shared/protocol.ts';

/**
 * From the whole block: the lines shown depend on how much context the user wants.
 * Around added code it is what was there without it; blank lines alone are nothing to start from.
 */
function oldCode({ lines }: Block): string | null {
  const old = lines.filter((line) => line.kind !== 'added');
  if (!old.some((line) => line.kind === 'removed' || line.text.trim() !== '')) return null;
  return old.map((line) => line.text).join('\n').replaceAll('\r', '');
}

function threadView(session: ReviewSession, thread: Thread): ThreadView {
  const { origin } = thread;
  const where = session.whereabouts(thread);
  const place = session.linesOf(thread);
  return {
    id: thread.id,
    state: thread.state,
    comment: thread.comment,
    code: proposalLines(thread),
    text: thread.code?.replaceAll('\r', '') ?? null,
    outside: thread.outside ?? [],
    outsideFits: session.outsideOf(thread.id).length === (thread.outside?.length ?? 0),
    own: thread.own ?? false,
    changed: session.isTouched(thread),
    onLines: thread.lines !== undefined,
    lines: place && place.count > 0 ? { side: place.side, start: place.start, count: place.count } : null,
    blockChanged: session.changedSince(thread),
    continued: session.continuedBy(thread) !== undefined,
    number: thread.state === 'sent' ? thread.number ?? null : null,
    earlier: thread.earlier ?? [],
    oldCode: withoutCarriageReturns(thread.lines?.code ?? readableCode(origin)),
    subject: commentSubject(session, thread),
    where: where && { text: where.shown, canOpen: where.present },
  };
}

/** A block that left the project; it stays in sight, to be brought back. */
function revertedView({ id, block, kind, own }: RevertedBlock): BlockView {
  const { done, undo } = revertWords(own);
  const cell = cellChange(block);
  const lines = cell?.lines ?? block.lines;
  return {
    id, news: null, title: titleOf(block), subject: subjectOf(block), place: '', change: changeOf(block), status: 'ok', note: null, edited: null,
    added: lines.filter((line) => line.kind === 'added').length,
    removed: lines.filter((line) => line.kind === 'removed').length,
    lines: linesOf(lines, null, null), preview: null, cell, code: '', oldCode: null, firstLine: 0, version: '',
    revert: null, reverted: { done, undo }, canPropose: false, commentable: null, canOpen: kind !== 'deleted', threads: [],
  };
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
  const oldLines = context > CONTEXT_LINES || compared ? await highlighter.oldLines(session, file) : [];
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
    // In a rewritten file each block is shown whole, so that the file can be read from top to bottom.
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
    subject: subjectOf(block),
    place: block.label ? [partOf(block), placeOf(block)].filter(Boolean).join(' · ') : '',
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
    commentable: block.kind === 'code' && !cell ? { first: block.newStart, last: block.newStart + block.newCount - 1 } : null,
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
