import { decodeBytes, type RawFile, type RawHunk, type RawLine } from './parseDiff.ts';
import { frameOf, functionsOf, isInsideFunction, isOnlyCloser, LONGEST_FUNCTION, type Rows, spanAround } from './splitFile.ts';
import { TRIVIA } from './symbols.ts';
import { type Declaration, type Outline, outlineOf } from './syntax.ts';
import type { Block, DiffLine } from '../types.ts';

/** Lines around a change that is not in a function; as in Git. */
const CONTEXT = 3;
/** Changes with at most this many unchanged lines between them are read together. Git joins those with up to six. */
const TOGETHER = 4;

/** A part of a file to review: a whole function, or changed lines with a few around them. */
export interface Piece extends RawHunk {
  readonly isFunction: boolean;
  readonly frame?: Block['frame'];
  readonly part?: Block['part'];
}

/** From one place in a list to another, the last one not included. */
interface Span { start: number; end: number }

/** The whole file as one diff. Null when the old version does not fit the changes. */
function wholeDiff({ hunks }: RawFile, oldText: string): RawLine[] | null {
  const texts = oldText.split('\n');
  const endsWithout = texts.at(-1) !== '';
  if (!endsWithout) texts.pop();
  const old = texts.map((raw, index): RawLine => ({ kind: 'context', raw, noNewline: endsWithout && index === texts.length - 1 }));
  const lines: RawLine[] = [];
  let at = 0;
  for (const hunk of hunks) {
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    while (at < start && at < old.length) lines.push(old[at++]!);
    for (const line of hunk.lines) {
      if (line.kind !== 'added' && old[at++]?.raw !== line.raw) return null;
      lines.push({ ...line });
    }
  }
  for (; at < old.length; at++) lines.push(old[at]!);
  return lines;
}

/** Where the changes are, each as long as it goes without a line that stayed. */
function runsOf(lines: readonly RawLine[]): Span[] {
  const runs: Span[] = [];
  lines.forEach(({ kind }, index) => {
    if (kind === 'context') return;
    if (runs.at(-1)?.end === index) runs.at(-1)!.end++;
    else runs.push({ start: index, end: index + 1 });
  });
  return runs;
}

/**
 * Takes a hunk of Git apart where its changes are too far from each other to be read together.
 * The lines between them are shown once: the change below has its three, the one above has the rest.
 */
export function splitHunk(hunk: RawHunk): RawHunk[] {
  const runs = runsOf(hunk.lines);
  const cuts = runs.slice(1).filter((run, index) => run.start - runs[index]!.end > TOGETHER).map(({ start }) => start - CONTEXT);
  if (cuts.length === 0) return [hunk];
  const count = (some: readonly RawLine[], other: RawLine['kind']) => some.filter(({ kind }) => kind !== other).length;
  let [oldStart, newStart] = [hunk.oldStart, hunk.newStart];
  return [0, ...cuts].map((from, index) => {
    // Each part has lines around its changes, so neither count is ever zero.
    const lines = hunk.lines.slice(from, cuts[index]);
    const part = { oldStart, oldCount: count(lines, 'added'), newStart, newCount: count(lines, 'removed'), lines };
    oldStart += part.oldCount;
    newStart += part.newCount;
    return part;
  });
}

/**
 * Where equal lines are next to a change, Git may show the end of one function as the end of
 * another. Moves such changes down, to where a function starts, if the same lines allow it.
 */
function slide(lines: RawLine[], outline: Outline): void {
  let [row, at] = [0, 0];
  for (const run of runsOf(lines)) {
    for (; at < run.start; at++) if (lines[at]!.kind !== 'removed') row++;
    const { kind } = lines[run.start]!;
    if (lines.slice(run.start, run.end).some((line) => line.kind !== kind)) continue;
    const isSame = (a: RawLine, b: RawLine | undefined) => b?.kind === 'context' && a.raw === b.raw && a.noNewline === b.noNewline;
    let by = 0;
    const length = run.end - run.start;
    const line = (index: number) => lines[index < length ? run.start + index : run.end + index - length]!;
    while (by < length && isInsideFunction(outline, row + by) && isSame(line(by), lines[run.end + by])) by++;
    const next = lines[run.end + by];
    if (by === 0 || isInsideFunction(outline, row + by) || (next && next.kind !== 'context')) continue;
    for (let index = 0; index < by; index++) {
      lines[run.start + index] = { ...lines[run.start + index]!, kind: 'context' };
      lines[run.end + index] = { ...lines[run.end + index]!, kind };
    }
  }
}

/** The function that the lines around a deletion belong to. */
function spanOfDeletion(outline: Outline, row: number, removed: readonly string[]): ReturnType<typeof spanAround> {
  const below = spanAround(outline, row);
  if (!below) return null;
  // Right above a function, only its comment is a part of it.
  const isInside = below.start < row || removed.every((text) => text.trim() !== '' && TRIVIA.test(text.trim()));
  return isInside ? below : null;
}

/** The brackets that a line opens, less those it closes. Those in texts count too: at worst a change stays in one piece. */
function depthOf(text: string): number {
  return (text.match(/[([{]/g)?.length ?? 0) - (text.match(/[)\]}]/g)?.length ?? 0);
}

/** Blank lines and braces, which are not read for themselves. */
const isFiller = (texts: readonly string[]) => texts.every(isOnlyCloser);

/**
 * Takes the changes of a file apart so that each short function with a change in it is one piece,
 * read as a whole. All other changes stay as Git shows them, but the lines around them stop where
 * the function or class they are in does. Every changed line is in exactly one piece, and pieces
 * never overlap.
 * Null when no change is in a function or class, or when it cannot be told.
 * @param oldText the old version, one character per byte
 */
export function functionPieces(path: string, raw: RawFile, oldText: string): Piece[] | null {
  const lines = wholeDiff(raw, oldText);
  if (!lines) return null;
  const texts = lines.map((line) => decodeBytes(line.raw));
  const current = lines.flatMap(({ kind }, index) => (kind === 'removed' ? [] : [index]));
  const file = current.map((index) => texts[index]!);
  const outline = outlineOf(path, lines[current.at(-1) ?? -1]?.noNewline ? file : [...file, '']);
  const before = outlineOf(path, [...oldText.split('\n').map(decodeBytes)]);
  if (!outline || !before) return null;
  slide(lines, outline);
  // The row in the file now of each line, or of the first one after it.
  const rows: number[] = [];
  let row = 0;
  for (const { kind } of lines) rows.push(kind === 'removed' ? row : row++);

  const functions: (Span & { longest: number; isNested: boolean })[] = [];
  const add = (spans: readonly (Rows & { isNested: boolean })[], also: Span = { start: Infinity, end: 0 }) => functions.push({
    start: Math.min(current[spans[0]!.start]!, also.start), end: Math.max(current[spans.at(-1)!.end - 1]! + 1, also.end),
    longest: Math.max(LONGEST_FUNCTION, ...spans.map(({ start, end }) => end - start)),
    isNested: spans.every(({ isNested }) => isNested),
  });
  const runs = runsOf(lines);
  for (const run of runs) {
    const inRun = Array.from({ length: run.end - run.start }, (_, index) => run.start + index);
    const added = inRun.filter((index) => lines[index]!.kind === 'added');
    if (added.length === 0) {
      const span = spanOfDeletion(outline, rows[run.start]!, inRun.map((index) => texts[index]!));
      if (span) add([span]);
      continue;
    }
    const fresh = { start: rows[added[0]!]!, end: rows[added.at(-1)!]! + 1 };
    const found = new Map<number, Rows & { isNested: boolean }>();
    // Only what is new can be told apart: nobody knows which old line belongs to which new one.
    const isNew = added.length === inRun.length;
    const hasCode = !isFiller(added.map((index) => texts[index]!));
    for (const index of added) {
      const span = spanAround(outline, rows[index]!, fresh);
      // A brace above new code does not say that its function changed: Git may show the one below as old.
      const isBorrowed = isNew && hasCode && isOnlyCloser(texts[index]!) && span !== null && span.start < fresh.start;
      if (span && !isBorrowed) found.set(span.start, span);
    }
    const spans = [...found.values()].sort((a, b) => a.start - b.start);
    if (spans.length === 0) continue;
    // The same goes for the end of one function that Git shows as the end of another.
    if (isNew && !isInsideFunction(outline, fresh.start)) spans.forEach((span) => add([span]));
    else add(spans, run);
  }

  const together: typeof functions = [];
  for (const span of functions.sort((a, b) => a.start - b.start)) {
    const last = together.at(-1);
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
      last.longest = Math.max(last.longest, span.longest);
      last.isNested &&= span.isNested;
    } else together.push(span);
  }
  // Several functions written again at once would make a block with no limit.
  const isShort = ({ start, end, longest }: Span & { longest: number }) =>
    lines.slice(start, end).filter(({ kind }) => kind !== 'removed').length <= longest;
  // Each block can be put back alone, so it must not hold only a part of an old function.
  const oldRows: number[] = [0];
  lines.forEach(({ kind }, index) => oldRows.push(oldRows[index]! + (kind === 'added' ? 0 : 1)));
  const oldFunctions = functionsOf(before);
  const isComplete = ({ start, end, isNested }: Span & { isNested: boolean }) => {
    const [first, last] = [oldRows[start]!, oldRows[end]!];
    return oldFunctions.every((old) => {
      const isApart = first === last ? first <= old.start || first >= old.end : last <= old.start || first >= old.end;
      return isApart || (first <= old.start && last >= old.end) || (isNested && old.start <= first && last <= old.end);
    });
  };
  // How many brackets the lines up to here open for the change, less those they close.
  const depths: number[] = [0];
  lines.forEach(({ kind }, index) => depths.push(depths[index]! + (kind === 'context' ? 0 : depthOf(texts[index]!) * (kind === 'added' ? 1 : -1))));
  let taken = together.filter((span) => isShort(span) && isComplete(span));
  // What Git shows as one change is taken apart into complete pieces, or not at all.
  const touches = (span: Span, run: Span) => span.start < run.end && run.start < span.end;
  for (let count = -1; count !== taken.length;) {
    count = taken.length;
    const isWrong = (run: Span) => {
      if (together.some((span) => touches(span, run) && !taken.includes(span))) return true;
      const cuts = taken.flatMap(({ start, end }) => [start, end]).filter((at) => at > run.start && at < run.end);
      return cuts.some((at) => depths[at] !== depths[run.start]);
    };
    const wrong = runs.filter(isWrong);
    taken = taken.filter((span) => !wrong.some((run) => touches(span, run)));
  }

  const isTaken = new Uint8Array(lines.length);
  const take = ({ start, end }: Span) => isTaken.fill(1, start, end);
  taken.forEach(take);
  const rest: (Span & { frame?: Block['frame']; part?: Block['part']; named?: readonly Declaration[]; isOne?: boolean })[] = [];
  for (const run of runsOf(lines.map((line, index) => (isTaken[index] ? { ...line, kind: 'context' } : line)))) {
    // Blank lines and braces go with the function next to them. In new code that starts with
    // a function they come after each, or else before.
    const [above, below] = [taken.find(({ end }) => end === run.start), taken.find(({ start }) => start === run.end)];
    if ((above ?? below) && isFiller(texts.slice(run.start, run.end))) {
      const isAfter = above && (!below || !runs.some(({ start, end }) => start <= run.start && run.end <= end && !isTaken[start]));
      if (isAfter) above.end = run.end;
      else below!.start = run.start;
      take(run);
      continue;
    }
    const last = rest.at(-1);
    const isNear = last && run.start - last.end <= TOGETHER && !isTaken.subarray(last.end, run.start).includes(1);
    if (isNear) last.end = run.end;
    else rest.push({ ...run });
  }
  for (const span of rest) {
    const { start, end } = span;
    while (span.start > 0 && start - span.start < CONTEXT && !isTaken[span.start - 1]) span.start--;
    while (span.end < lines.length && span.end - end < CONTEXT && !isTaken[span.end]) span.end++;

    const shown = Array.from({ length: span.end - span.start }, (_, index): DiffLine => {
      const at = span.start + index;
      const { kind } = lines[at]!;
      return { kind, text: texts[at]!, ...(kind !== 'added' && { oldNo: oldRows[at]! + 1 }), ...(kind !== 'removed' && { newNo: rows[at]! + 1 }) };
    });
    const frame = frameOf(outline, before, shown, rows[span.start]!);
    if (frame.start !== undefined) {
      while (span.start < start && rows[span.start]! < frame.start) span.start++;
      // Where the function starts, all of its comment is there too.
      if (rows[span.start]! <= frame.header!) {
        while (span.start > 0 && rows[span.start]! > frame.start && lines[span.start - 1]!.kind === 'context' && !isTaken[span.start - 1]) span.start--;
      }
    }
    // Lines between two changes say more above the second than below the first.
    const previous = rest[rest.indexOf(span) - 1];
    if (previous) previous.end = Math.min(previous.end, span.start);
    if (frame.end !== undefined) while (span.end > end && rows[span.end - 1]! >= frame.end) span.end--;
    [span.named, span.isOne] = [frame.named, frame.isOne];
    if (frame.start === undefined && frame.end === undefined) continue;
    const following = rows[span.end] ?? file.length;
    span.frame = {
      ...(frame.start !== undefined && { above: Math.max(0, rows[span.start]! - frame.start), comment: frame.header! - frame.start }),
      ...(frame.end !== undefined && { below: Math.max(0, frame.end - following) }),
    };
  }
  if (taken.length === 0 && rest.every((span) => !span.frame)) return null;
  for (const span of rest) {
    const [declaration] = span.named ?? [];
    if (!span.isOne || !declaration) continue;
    const parts = rest.filter(({ named }) => named?.includes(declaration));
    const isLonger = declaration.kind === 'function' && (span.frame!.above! > 0 || span.frame!.below! > 0);
    if (parts.length === 1 && !isLonger) continue;
    span.part = { index: parts.indexOf(span) + 1, count: parts.length, ...(isLonger && { lines: declaration.end - declaration.start + 1 }) };
  }

  const pieces = [...taken.map((span) => ({ ...span, isFunction: true, frame: undefined, part: undefined })), ...rest.map((span) => ({ ...span, isFunction: false, frame: span.frame, part: span.part }))]
    .sort((a, b) => a.start - b.start);
  let [at, oldLine, newLine] = [0, 0, 0];
  const count = (some: readonly RawLine[], other: RawLine['kind']) => some.filter(({ kind }) => kind !== other).length;
  return pieces.map(({ start, end, isFunction, frame, part }) => {
    const [skipped, inside] = [lines.slice(at, start), lines.slice(start, end)];
    const [oldCount, newCount] = [count(inside, 'added'), count(inside, 'removed')];
    oldLine += count(skipped, 'added');
    newLine += count(skipped, 'removed');
    const piece: Piece = {
      oldStart: oldCount > 0 ? oldLine + 1 : oldLine, oldCount,
      newStart: newCount > 0 ? newLine + 1 : newLine, newCount, lines: inside, isFunction, ...(frame && { frame }), ...(part && { part }),
    };
    [at, oldLine, newLine] = [end, oldLine + oldCount, newLine + newCount];
    return piece;
  });
}

/** Whether `functionPieces` may find something. It needs the old version, which takes time to read. */
export function mayHavePieces(raw: RawFile, text: string | null): boolean {
  if (raw.added || raw.deleted || raw.binary || raw.hunks.length === 0 || text === null) return false;
  return outlineOf(raw.newPath, text.split('\n')) !== null;
}
