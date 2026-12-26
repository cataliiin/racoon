import { functionsOf, isInsideFunction, LONGEST_FUNCTION, type Rows, spanAround } from '../code/functions.ts';
import { TRIVIA } from '../code/symbols.ts';
import type { Span } from '../diff/hunks.ts';
import type { FileDiff } from './fileDiff.ts';

/** Functions that may be read as a whole, because something in them changed. */
interface Candidate extends Span {
  /** The most lines it may have. */
  longest: number;
  /** It is inside a longer function. */
  isNested: boolean;
}

type Found = Rows & { isNested: boolean };

/** Several functions that a change touches, with the change itself. */
function candidateOf({ lineOfRow }: FileDiff, found: readonly Found[], run?: Span): Candidate {
  const [first, last] = [found[0]!, found.at(-1)!];
  return {
    start: Math.min(lineOfRow[first.start]!, run?.start ?? Infinity),
    end: Math.max(lineOfRow[last.end - 1]! + 1, run?.end ?? 0),
    longest: Math.max(LONGEST_FUNCTION, ...found.map(({ start, end }) => end - start)),
    isNested: found.every(({ isNested }) => isNested),
  };
}

/** The function that the lines around a deletion belong to. */
function aroundDeletion({ outline, rows, texts }: FileDiff, run: Span): Found | null {
  const row = rows[run.start]!;
  const below = spanAround(outline, row);
  if (!below) return null;
  // Right above a function, only its comment is a part of it.
  const isInside = below.start < row || texts.slice(run.start, run.end).every((text) => text.trim() !== '' && TRIVIA.test(text.trim()));
  return isInside ? below : null;
}

/** The functions that a change touches, each on its own where that can be told. */
function touchedBy(diff: FileDiff, run: Span): Candidate[] {
  const { lines, rows, outline } = diff;
  const added = rows.slice(run.start, run.end).filter((_, index) => lines[run.start + index]!.kind === 'added');
  if (added.length === 0) {
    const found = aroundDeletion(diff, run);
    return found ? [candidateOf(diff, [found], run)] : [];
  }
  const fresh = { start: added[0]!, end: added.at(-1)! + 1 };
  const found = new Map<number, Found>();
  for (const row of added) {
    const span = spanAround(outline, row, fresh);
    if (span) found.set(span.start, span);
  }
  const functions = [...found.values()].sort((a, b) => a.start - b.start);
  if (functions.length === 0) return [];
  // Only what is new can be told apart: nobody knows which old line belongs to which new one.
  const isNew = added.length === run.end - run.start && !isInsideFunction(outline, fresh.start);
  return isNew ? functions.map((one) => candidateOf(diff, [one])) : [candidateOf(diff, functions, run)];
}

/** Those that share lines become one. */
function joinShared(candidates: readonly Candidate[]): Candidate[] {
  const joined: Candidate[] = [];
  for (const candidate of [...candidates].sort((a, b) => a.start - b.start)) {
    const last = joined.at(-1);
    if (last && candidate.start < last.end) {
      last.end = Math.max(last.end, candidate.end);
      last.longest = Math.max(last.longest, candidate.longest);
      last.isNested &&= candidate.isNested;
    } else joined.push({ ...candidate });
  }
  return joined;
}

/** Each block can be put back alone, so it must not hold only a part of an old function. */
function holdsWholeFunctions({ oldRows }: FileDiff, old: readonly Rows[], { start, end, isNested }: Candidate): boolean {
  const [first, last] = [oldRows[start]!, oldRows[end]!];
  return old.every((one) => {
    const isApart = first === last ? first <= one.start || first >= one.end : last <= one.start || first >= one.end;
    return isApart || (first <= one.start && last >= one.end) || (isNested && one.start <= first && last <= one.end);
  });
}

/** What Git shows as one change is taken apart into complete pieces, or not at all. */
function dropIncomplete({ runs, depths }: FileDiff, candidates: readonly Candidate[], good: Set<Candidate>): void {
  let next = 0;
  const touching = runs.map((run) => {
    while (next < candidates.length && candidates[next]!.end <= run.start) next++;
    const spans: Candidate[] = [];
    for (let index = next; index < candidates.length && candidates[index]!.start < run.end; index++) spans.push(candidates[index]!);
    return { run, spans };
  });
  for (let count = -1; count !== good.size;) {
    count = good.size;
    const wrong = touching.filter(({ run, spans }) => spans.some((span) => !good.has(span)) || spans
      .flatMap(({ start, end }) => [start, end]).some((at) => at > run.start && at < run.end && depths[at] !== depths[run.start]));
    wrong.forEach(({ spans }) => spans.forEach((span) => good.delete(span)));
  }
}

/** The short functions with a change in them, from top to bottom. */
export function wholeFunctions(diff: FileDiff): Span[] {
  const candidates = joinShared(diff.runs.flatMap((run) => touchedBy(diff, run)));
  const old = functionsOf(diff.before);
  // Several functions written again at once would make a block with no limit.
  const isShort = ({ start, end, longest }: Candidate) => diff.lines.slice(start, end).filter(({ kind }) => kind !== 'removed').length <= longest;
  const good = new Set(candidates.filter((candidate) => isShort(candidate) && holdsWholeFunctions(diff, old, candidate)));
  dropIncomplete(diff, candidates, good);
  return [...good].map(({ start, end }) => ({ start, end }));
}
