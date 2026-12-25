import { markChangedWords, type Range } from '../../core/diff/wordDiff.ts';
import { compareLines } from '../../core/edits/proposal.ts';
import { highlightLines, type Token } from '../../core/formats/highlight.ts';
import { cellSource, isCell } from '../../core/formats/notebook.ts';
import type { Anchor, DiffLine, Thread } from '../../core/types.ts';
import type { Colors } from './highlighter.ts';
import type { LineView, Span } from '../../shared/protocol.ts';

export function spansOf(text: string, tokens: readonly Token[] | undefined, mark: Range | undefined): Span[] {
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

export function linesOf(source: readonly DiffLine[], before: Colors, after: Colors): LineView[] {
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

export function withoutCarriageReturns(lines: readonly string[]): string {
  return lines.map((line) => line.replace(/\r$/, '')).join('\n');
}

/** Leaves out long runs of unchanged lines: the block itself is right next to them. */
export function shorten(lines: readonly LineView[], context: number): LineView[] {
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
export function readableCode(origin: Anchor): readonly string[] {
  const code = origin.code.length > 0 ? origin.code : origin.removed;
  return (isCell(origin) && cellSource(code)) || code;
}
