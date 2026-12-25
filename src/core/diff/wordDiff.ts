import type { DiffLine } from '../types.ts';

/** Part of a line that differs from its counterpart, end exclusive. */
export type Range = readonly [start: number, end: number];

function changedRanges(before: string, after: string): [Range, Range] | null {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < limit - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  // Widen to whole words: half a changed identifier is harder to read.
  const word = /[\p{L}\p{N}_$]/u;
  while (prefix > 0 && word.test(before[prefix - 1]!)) prefix--;
  while (suffix > 0 && word.test(before.at(-suffix)!)) suffix--;
  const common = before.slice(0, prefix).trim().length + before.slice(before.length - suffix).trim().length;
  // Mostly different lines read better without marks.
  if (common < 0.3 * Math.max(before.trim().length, after.trim().length)) return null;
  return [
    [prefix, before.length - suffix],
    [prefix, after.length - suffix],
  ];
}

/** Marks the changed words of every removed line followed by its replacement. */
export function markChangedWords(lines: readonly DiffLine[]): Map<number, Range> {
  const marks = new Map<number, Range>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== 'removed') {
      i++;
      continue;
    }
    const start = i;
    while (lines[i]?.kind === 'removed') i++;
    const middle = i;
    while (lines[i]?.kind === 'added') i++;
    if (middle - start !== i - middle) continue;
    for (let offset = 0; offset < middle - start; offset++) {
      const ranges = changedRanges(lines[start + offset]!.text, lines[middle + offset]!.text);
      if (!ranges) continue;
      marks.set(start + offset, ranges[0]);
      marks.set(middle + offset, ranges[1]);
    }
  }
  return marks;
}
