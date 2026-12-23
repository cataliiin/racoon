import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { highlightLines, type Token } from '../core/highlight.ts';
import { lineRange, type MessagePart } from '../core/message.ts';
import { allBlocks, type Block, currentCode, type DiffLine, type FileChange, type Thread } from '../core/types.ts';
import { compareLines } from '../core/proposal.ts';
import { markChangedWords, type Range } from '../core/wordDiff.ts';
import { readBlob } from '../git/snapshot.ts';
import type {
  BlockView, FileView, LineView, PanelState, PartView, RecapState, Span, ThreadView,
} from '../shared/protocol.ts';
import type { RevertedBlock, ReviewSession } from './session.ts';

const CHANGE = { added: 'new', modified: 'modified', removed: 'deleted' } as const;

export function placeOf(block: Block): string {
  if (block.kind === 'meta') return '';
  return block.newCount > 0
    ? lineRange(block.newStart, block.newCount)
    : `${lineRange(block.oldStart, block.oldCount)} of the old version`;
}

export function titleOf(block: Block): string {
  if (block.kind === 'meta') return 'File';
  if (block.label) return block.label;
  const place = placeOf(block);
  return place.charAt(0).toUpperCase() + place.slice(1);
}

export function changeOf(block: Block): string {
  return CHANGE[block.change];
}

interface RevertWords { readonly action: string; readonly done: string; readonly undo: string }

// Whose code it is has to be clear, also next to code the user has just written.
const REVERT: Record<Block['change'], RevertWords> = {
  modified: { action: 'Remove agent’s change', done: 'Agent’s change removed', undo: 'Bring back agent’s change' },
  added: { action: 'Remove agent’s code', done: 'Agent’s code removed', undo: 'Bring back agent’s code' },
  removed: { action: 'Restore deleted code', done: 'Deleted code restored', undo: 'Delete code again' },
};
const REVERT_OWN: RevertWords = {
  action: 'Remove all changes, mine too', done: 'All changes removed', undo: 'Bring back all changes',
};

/** What putting the old code back is called for a block, before and after. */
export function revertWords(block: Block, own: boolean): RevertWords {
  return own ? REVERT_OWN : REVERT[block.change];
}

/** The way VS Code writes the names of commands. */
export function titleCase(text: string): string {
  return text.replace(/(^| )\p{L}/gu, (letter) => letter.toUpperCase());
}

type Colors = readonly (readonly Token[])[] | null;

/** Colors for whole files; a hunk alone may start inside a comment or string. */
export class Highlighter {
  readonly #cache = new Map<string, Colors>();

  async colors(session: ReviewSession, file: FileChange): Promise<{ before: Colors; after: Colors }> {
    const { root } = session.repository;
    const [before, after] = await Promise.all([
      this.#cached(file.oldPath ?? file.path, file.oldBlob, () => readBlob(root, file.oldBlob)),
      this.#cached(file.path, file.newBlob, async () =>
        file.readable ? readFile(path.join(root, file.path), 'utf8').catch(() => null) : null,
      ),
    ]);
    return { before, after };
  }

  async #cached(name: string, blob: string, read: () => Promise<string | null>): Promise<Colors> {
    const key = `${name}\0${blob}`;
    if (!this.#cache.has(key)) {
      const code = await read();
      if (this.#cache.size > 40) this.#cache.clear();
      this.#cache.set(key, code === null ? null : highlightLines(name, code.replaceAll('\r\n', '\n')));
    }
    return this.#cache.get(key) ?? null;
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

function threadView(session: ReviewSession, thread: Thread): ThreadView {
  const { origin } = thread;
  return {
    id: thread.id,
    state: thread.state,
    comment: thread.comment,
    code: proposalLines(thread),
    text: thread.code?.replaceAll('\r', '') ?? null,
    mode: thread.mode,
    outside: thread.outside?.length ?? 0,
    own: thread.own ?? false,
    changed: session.changedSince(thread),
    oldCode: withoutCarriageReturns(origin.code.length > 0 ? origin.code : origin.removed),
    place: [origin.label, lineRange(origin.newStart, origin.newCount)].filter(Boolean).join(' · '),
  };
}

/** A block that left the project; it stays in sight, to be brought back. */
function revertedView({ id, block, kind, own }: RevertedBlock): BlockView {
  const { done, undo } = revertWords(block, own);
  return {
    id, title: titleOf(block), place: '', change: changeOf(block), status: 'ok', note: null, edited: null,
    added: block.lines.filter((line) => line.kind === 'added').length,
    removed: block.lines.filter((line) => line.kind === 'removed').length,
    lines: linesOf(block.lines, null, null), code: '', firstLine: 0,
    revert: null, reverted: { done, undo }, canPropose: false, canOpen: kind !== 'deleted', threads: [],
  };
}

/** Colors for code that is still being written, seen in its place in the file. */
export async function colorsOf(session: ReviewSession, block: Block, code: string): Promise<[string, string][][]> {
  const text = await readFile(path.join(session.repository.root, block.path), 'utf8').catch(() => '');
  const lines = text.replaceAll('\r', '').split('\n');
  const start = block.newCount === 0 ? block.newStart : block.newStart - 1;
  const written = code.split('\n');
  lines.splice(start, block.newCount, ...written);
  const tokens = highlightLines(block.path, lines.join('\n'))?.slice(start, start + written.length) ?? [];
  return tokens.map((line) => line.map(([part, style]) => [part, style]));
}

async function fileView(session: ReviewSession, highlighter: Highlighter, file: FileChange): Promise<FileView> {
  const { before, after } = await highlighter.colors(session, file);
  const blocks = file.blocks.map((block): BlockView => ({
    id: block.id,
    title: titleOf(block),
    place: block.label ? placeOf(block) : '',
    change: changeOf(block),
    status: session.status(block),
    note: block.note ?? null,
    edited: session.isOwn(block) ? { before: session.ownOf(block)?.edit?.change.added.join('\n').replaceAll('\r', '') ?? null } : null,
    added: block.lines.filter((line) => line.kind === 'added').length,
    removed: block.lines.filter((line) => line.kind === 'removed').length,
    lines: linesOf(block.lines, before, after),
    code: currentCode(block).join('\n').replaceAll('\r', ''),
    firstLine: block.newCount === 0 ? block.newStart + 1 : block.newStart,
    revert: session.canRevert(block) ? revertWords(block, session.isOwn(block)).action : null,
    reverted: null,
    canPropose: file.editable && block.kind === 'code',
    canOpen: file.status !== 'deleted',
    threads: session.threadsOf(block).map((thread) => threadView(session, thread)),
  }));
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
      : file.oldPath ? `renamed from ${file.oldPath}`
      : null,
    blocks,
    comments: session.fileThreads(file.path).map((thread) => threadView(session, thread)),
    canComment: !session.isFileOk(file.path),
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

export async function panelState(
  session: ReviewSession,
  highlighter: Highlighter,
  path: string | null,
): Promise<PanelState> {
  const paths = listedPaths(session);
  const shown = path !== null && paths.includes(path) ? path : (paths[0] ?? null);
  const file = shown === null ? undefined : session.findFile(shown);
  const view =
    file ? await fileView(session, highlighter, file)
    : shown !== null ? {
        path: shown, note: 'no changes now', blocks: session.reverted(shown).map(revertedView), canComment: false,
        comments: session.fileThreads(shown).map((thread) => threadView(session, thread)),
        loose: session.looseThreads(shown).map((thread) => threadView(session, thread)),
      }
    : null;
  return {
    scope: session.scopeLabel,
    error: session.error,
    ...session.progress(),
    drafts: session.drafts.length,
    fileIndex: shown === null ? 0 : paths.indexOf(shown),
    fileCount: paths.length,
    file: view,
  };
}

function partView(part: MessagePart): PartView {
  if (part.kind !== 'code') return part;
  const { title, code, path, role } = part;
  const diff = role === 'outside';
  const colors = diff ? null : highlightLines(path, code.replaceAll('\r', ''));
  return {
    kind: 'code',
    title,
    role,
    lines: code.replaceAll('\r', '').split('\n').map((text, index): LineView => ({
      kind: !diff ? 'context' : text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : 'gap',
      oldNo: null,
      newNo: null,
      spans: spansOf(text, colors?.[index], undefined),
    })),
  };
}

export function recapState(session: ReviewSession): RecapState {
  const { form, lastSent } = session;
  const empty = session.leaving.length === 0 && form.note.trim() === '';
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
        code: proposalLines(thread),
        mode: thread.mode,
        outside: thread.outside?.length ?? 0,
        own,
        changed: kind === 'block' && session.changedSince(thread),
        held: thread.held ?? false,
        canPropose: block?.kind === 'code' && (session.findFile(block.path)?.editable ?? false),
      };
    }),
    unanswered: session.unanswered.map((thread) => ({
      id: thread.id,
      place: [thread.track.path, thread.track.label].filter(Boolean).join(' · '),
      comment: thread.comment.trim() || 'Your proposed code',
    })),
    toReview: allBlocks(session.snapshot).filter((block) => session.status(block) === 'needs_review').length,
    message: empty ? '' : session.preview(),
    parts: empty ? [] : session.previewParts().map(partView),
    last: lastSent ? { ...lastSent, canTakeBack: session.canTakeBack } : null,
  };
}
