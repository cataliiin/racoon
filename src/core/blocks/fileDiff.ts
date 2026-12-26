import { type Outline, outlineOf } from '../code/syntax.ts';
import { runsOf, type Span, wholeDiff } from '../diff/hunks.ts';
import { decodeBytes, type RawFile, type RawLine } from '../diff/parseDiff.ts';
import { type Paired, pairFunctions } from './pairFunctions.ts';

/** A whole file as one diff, sorted by function, with what is needed to take it apart. */
export interface FileDiff extends Paired {
  readonly texts: readonly string[];
  /** The declarations of the file now, and of its old version. */
  readonly outline: Outline;
  readonly before: Outline;
  /** For each line, its row in the file now, or that of the first line after it. One more for the end. */
  readonly rows: readonly number[];
  /** The same in the old version. */
  readonly oldRows: readonly number[];
  /** For each row of the file now, its line in the diff. */
  readonly lineOfRow: readonly number[];
  /** Each change, as long as it goes without a line that stayed. Those of two functions are apart. */
  readonly runs: readonly Span[];
  /** Where a change ends, although the next line is changed too. */
  readonly cuts: ReadonlySet<number>;
  /** How many brackets the changes above each line open, less those they close. */
  readonly depths: readonly number[];
}

/** The brackets that a line opens, less those it closes. Those in texts count too: at worst a change stays in one piece. */
function depthOf(text: string): number {
  return (text.match(/[([{]/g)?.length ?? 0) - (text.match(/[)\]}]/g)?.length ?? 0);
}

/** Where the changes of one function touch those of the next, and what is between functions closes the brackets it opens. */
function cutsBetween({ lines, groups, inside }: Paired, opened: readonly number[]): Set<number> {
  const cuts = new Set<number>();
  let depth = 0;
  lines.forEach(({ kind }, index) => {
    if (index > 0 && groups[index] !== groups[index - 1]) {
      const isTouching = kind !== 'context' && lines[index - 1]!.kind !== 'context';
      if (isTouching && depth === 0) cuts.add(index);
      if (!isTouching) depth = 0;
    }
    if (!inside[index]) depth += opened[index]!;
  });
  return cuts;
}

/** The sums of the numbers before each one, and of all of them. */
function sumsOf(numbers: readonly number[]): number[] {
  const sums = [0];
  numbers.forEach((number, index) => sums.push(sums[index]! + number));
  return sums;
}

/**
 * Null when the declarations cannot be told, or when the old version does not fit the changes.
 * @param oldText the old version, one character per byte
 */
export function readFileDiff(path: string, raw: RawFile, oldText: string): FileDiff | null {
  const whole = wholeDiff(raw, oldText);
  if (!whole) return null;
  const now = whole.filter(({ kind }) => kind !== 'removed');
  const file = now.map((line) => decodeBytes(line.raw));
  const outline = outlineOf(path, now.at(-1)?.noNewline ? file : [...file, '']);
  const before = outlineOf(path, oldText.split('\n').map(decodeBytes));
  if (!outline || !before) return null;

  const paired = pairFunctions(whole, outline, before);
  const { lines } = paired;
  const texts = lines.map((line) => decodeBytes(line.raw));
  const opened = lines.map(({ kind }, index) => (kind === 'context' ? 0 : depthOf(texts[index]!) * (kind === 'added' ? 1 : -1)));
  const cuts = cutsBetween(paired, opened);
  const without = (other: RawLine['kind']) => sumsOf(lines.map(({ kind }) => (kind === other ? 0 : 1)));
  return {
    ...paired, texts, outline, before, cuts,
    rows: without('removed'), oldRows: without('added'),
    lineOfRow: lines.flatMap(({ kind }, index) => (kind === 'removed' ? [] : [index])),
    runs: runsOf(lines, cuts), depths: sumsOf(opened),
  };
}
