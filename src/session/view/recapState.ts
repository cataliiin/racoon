import { markChangedWords } from '../../core/diff/wordDiff.ts';
import { highlightLines } from '../../core/formats/highlight.ts';
import { isCell } from '../../core/formats/notebook.ts';
import { lineRange, type MessagePart } from '../../core/review/message.ts';
import { allBlocks, type DiffLine, type Thread } from '../../core/types.ts';
import type { ReviewSession } from '../session.ts';
import { proposalLines, spansOf } from './lines.ts';
import { amountOf, titleOf } from './words.ts';
import type { LineView, PartView, RecapState, Span } from '../../shared/protocol.ts';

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
