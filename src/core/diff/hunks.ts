import { CONTEXT_LINES } from './contextLines.ts';
import type { RawFile, RawHunk, RawLine } from './parseDiff.ts';

/** Changes with at most this many unchanged lines between them are read together. Git joins those with up to six. */
export const TOGETHER = 4;

/** From one place in a list to another, the last one not included. */
export interface Span { start: number; end: number }

const countWithout = (lines: readonly RawLine[], other: RawLine['kind']) => lines.filter(({ kind }) => kind !== other).length;

/** The whole file as one diff. Null when the old version does not fit the changes. */
export function wholeDiff({ hunks }: RawFile, oldText: string): RawLine[] | null {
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

/** A line of one version of a file. */
type SideLine = Omit<RawLine, 'kind'>;

/** Both versions of a file, from the old one and the changes. Null when they do not fit. */
export function bothVersions(raw: RawFile, oldText: string | null): { old: SideLine[]; now: SideLine[] } | null {
  const before = oldText?.split('\n') ?? [];
  const old: SideLine[] = before.map((line, index) => ({ raw: line, noNewline: index === before.length - 1 }));
  if (before.at(-1) === '') old.pop();
  const now: SideLine[] = [];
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

/**
 * Where the changes are, each as long as it goes without a line that stayed.
 * @param cuts lines where a change ends too
 */
export function runsOf(lines: readonly Pick<RawLine, 'kind'>[], cuts?: ReadonlySet<number>): Span[] {
  const runs: Span[] = [];
  lines.forEach(({ kind }, index) => {
    if (kind === 'context') return;
    if (runs.at(-1)?.end === index && !cuts?.has(index)) runs.at(-1)!.end++;
    else runs.push({ start: index, end: index + 1 });
  });
  return runs;
}

/** Some parts of a diff as hunks, with their places in both versions. Both are counted from the lines before the first one. */
export function hunksAt(lines: readonly RawLine[], spans: readonly Span[], oldBefore = 0, newBefore = 0): RawHunk[] {
  let [at, oldLine, newLine] = [0, oldBefore, newBefore];
  return spans.map(({ start, end }) => {
    const [skipped, inside] = [lines.slice(at, start), lines.slice(start, end)];
    const [oldCount, newCount] = [countWithout(inside, 'added'), countWithout(inside, 'removed')];
    oldLine += countWithout(skipped, 'added');
    newLine += countWithout(skipped, 'removed');
    const hunk = {
      oldStart: oldCount > 0 ? oldLine + 1 : oldLine, oldCount,
      newStart: newCount > 0 ? newLine + 1 : newLine, newCount, lines: inside,
    };
    [at, oldLine, newLine] = [end, oldLine + oldCount, newLine + newCount];
    return hunk;
  });
}

/**
 * Takes a hunk of Git apart where its changes are too far from each other to be read together.
 * The lines between them are shown once: the change below has its three, the one above has the rest.
 */
export function splitHunk(hunk: RawHunk): RawHunk[] {
  const runs = runsOf(hunk.lines);
  const cuts = runs.slice(1).filter((run, index) => run.start - runs[index]!.end > TOGETHER).map(({ start }) => start - CONTEXT_LINES);
  if (cuts.length === 0) return [hunk];
  // Each part has lines around its changes, so neither count is ever zero.
  const spans = [0, ...cuts].map((start, index) => ({ start, end: cuts[index] ?? hunk.lines.length }));
  return hunksAt(hunk.lines, spans, hunk.oldStart - 1, hunk.newStart - 1);
}
