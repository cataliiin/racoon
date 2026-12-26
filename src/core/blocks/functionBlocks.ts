import { isOnlyCloser } from '../code/functions.ts';
import { frameOf } from '../code/names.ts';
import { type Declaration, outlineOf } from '../code/syntax.ts';
import { CONTEXT_LINES } from '../diff/contextLines.ts';
import { hunksAt, runsOf, type Span, TOGETHER } from '../diff/hunks.ts';
import type { RawFile, RawHunk } from '../diff/parseDiff.ts';
import type { Block, DiffLine } from '../types.ts';
import { type FileDiff, readFileDiff } from './fileDiff.ts';
import { wholeFunctions } from './wholeFunctions.ts';

/** A part of a file to review: a whole function, or changed lines with a few around them. */
export interface Piece extends RawHunk {
  readonly isFunction: boolean;
  readonly frame?: Block['frame'];
  readonly part?: Block['part'];
}

/** Changed lines that are not in a function read as a whole. */
interface Rest extends Span {
  /** The function they are in, when they are in one. */
  group?: number;
}

interface FramedRest extends Span {
  readonly frame?: Block['frame'];
  /** The declarations its title names. */
  readonly named: readonly Declaration[];
  /** All the changes are in the same one. */
  readonly isOne: boolean;
}

/** Which lines are already in a block. */
function takenLines({ lines }: FileDiff, functions: readonly Span[]): Uint8Array {
  const taken = new Uint8Array(lines.length);
  functions.forEach(({ start, end }) => taken.fill(1, start, end));
  return taken;
}

/** The changes that are in no block yet. */
function changesLeft({ lines, cuts }: FileDiff, taken: Uint8Array): Span[] {
  return runsOf(lines.map(({ kind }, index) => ({ kind: taken[index] ? 'context' : kind })), cuts);
}

/**
 * Blank lines and braces are not read for themselves, so they go with the function next to them:
 * in new code that starts with a function they come after each, or else before.
 */
function giveFillerAway(diff: FileDiff, functions: Span[]): void {
  const taken = takenLines(diff, functions);
  const [endingAt, startingAt] = [new Map(functions.map((one) => [one.end, one])), new Map(functions.map((one) => [one.start, one]))];
  for (const run of changesLeft(diff, taken)) {
    const [above, below] = [endingAt.get(run.start), startingAt.get(run.end)];
    if (!(above ?? below) || !diff.texts.slice(run.start, run.end).every(isOnlyCloser)) continue;
    const isAfter = above && (!below || !diff.runs.some(({ start, end }) => start <= run.start && run.end <= end && !taken[start]));
    if (isAfter) {
      above.end = run.end;
      endingAt.set(run.end, above);
    } else {
      below!.start = run.start;
      startingAt.set(run.start, below!);
    }
    taken.fill(1, run.start, run.end);
  }
}

/** Puts the changes that are left together where they are near each other, and in the same function. */
function joinNear(diff: FileDiff, taken: Uint8Array): Rest[] {
  const rest: Rest[] = [];
  for (const run of changesLeft(diff, taken)) {
    const last = rest.at(-1);
    const group = diff.groups.slice(run.start, run.end).findLast((_, index) => diff.inside[run.start + index]);
    const isNear = last && run.start - last.end <= TOGETHER && !taken.subarray(last.end, run.start).includes(1);
    if (isNear && (group === undefined || last.group === undefined || last.group === group)) {
      last.end = run.end;
      if (group !== undefined) last.group = group;
    } else rest.push({ ...run, ...(group !== undefined && { group }) });
  }
  return rest;
}

/** Adds the lines around each change. They stop where the function or class that gives it its name does. */
function withLinesAround(diff: FileDiff, rest: readonly Span[], taken: Uint8Array): FramedRest[] {
  const { lines, texts, rows, oldRows, outline, before } = diff;
  const isFree = (index: number) => lines[index]?.kind === 'context' && !taken[index];
  const framed: { -readonly [Key in keyof FramedRest]: FramedRest[Key] }[] = [];
  for (const { start, end } of rest) {
    const span = { start, end };
    while (start - span.start < CONTEXT_LINES && isFree(span.start - 1)) span.start--;
    while (span.end - end < CONTEXT_LINES && isFree(span.end)) span.end++;

    const shown = lines.slice(span.start, span.end).map(({ kind }, index): DiffLine => {
      const at = span.start + index;
      return { kind, text: texts[at]!, ...(kind !== 'added' && { oldNo: oldRows[at]! + 1 }), ...(kind !== 'removed' && { newNo: rows[at]! + 1 }) };
    });
    const { start: top, header, end: bottom, named, isOne } = frameOf(outline, before, shown, rows[span.start]!);
    if (top !== undefined) {
      while (span.start < start && rows[span.start]! < top) span.start++;
      // Where the function starts, all of its comment is there too.
      if (rows[span.start]! <= header!) while (rows[span.start]! > top && isFree(span.start - 1)) span.start--;
    }
    // Lines between two changes say more above the second than below the first.
    const previous = framed.at(-1);
    if (previous) previous.end = Math.min(previous.end, span.start);
    if (bottom !== undefined) while (span.end > end && rows[span.end - 1]! >= bottom) span.end--;
    framed.push({
      ...span, named, isOne,
      ...((top !== undefined || bottom !== undefined) && { frame: {
        ...(top !== undefined && { above: Math.max(0, rows[span.start]! - top), comment: header! - top }),
        ...(bottom !== undefined && { below: Math.max(0, bottom - rows[span.end]!) }),
      } }),
    });
  }
  return framed;
}

/** Which change of its function or class this is, when there are more, or when it is not all of it. */
function partOf(one: FramedRest, rest: readonly FramedRest[]): Block['part'] {
  const [declaration] = one.named;
  if (!one.isOne || !declaration) return undefined;
  const parts = rest.filter(({ named }) => named.includes(declaration));
  const isLonger = declaration.kind === 'function' && (one.frame!.above! > 0 || one.frame!.below! > 0);
  if (parts.length === 1 && !isLonger) return undefined;
  return { index: parts.indexOf(one) + 1, count: parts.length, ...(isLonger && { lines: declaration.end - declaration.start + 1 }) };
}

/**
 * Takes the changes of a file apart so that each short function with a change in it is one piece,
 * read as a whole. All other changes stay as Git shows them, but the lines around them stop where
 * the function or class they are in does. Every changed line is in exactly one piece, and pieces
 * never overlap.
 * Null when no change is in a function or class, or when it cannot be told.
 * @param oldText the old version, one character per byte
 */
export function functionPieces(path: string, raw: RawFile, oldText: string): Piece[] | null {
  const diff = readFileDiff(path, raw, oldText);
  if (!diff) return null;
  const functions = wholeFunctions(diff);
  giveFillerAway(diff, functions);
  const taken = takenLines(diff, functions);
  const rest = withLinesAround(diff, joinNear(diff, taken), taken);
  if (functions.length === 0 && rest.every(({ frame }) => !frame)) return null;

  const pieces = [
    ...functions.map(({ start, end }) => ({ start, end, about: { isFunction: true } })),
    ...rest.map((one) => {
      const part = partOf(one, rest);
      return { start: one.start, end: one.end, about: { isFunction: false, ...(one.frame && { frame: one.frame }), ...(part && { part }) } };
    }),
  ].sort((a, b) => a.start - b.start);
  return hunksAt(diff.lines, pieces).map((hunk, index) => ({ ...hunk, ...pieces[index]!.about }));
}

/** Whether `functionPieces` may find something. It needs the old version, which takes time to read. */
export function mayHavePieces(raw: RawFile, text: string | null): boolean {
  if (raw.added || raw.deleted || raw.binary || raw.hunks.length === 0 || text === null) return false;
  return outlineOf(raw.newPath, text.split('\n')) !== null;
}
