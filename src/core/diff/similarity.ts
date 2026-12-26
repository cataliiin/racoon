/** Without indentation and blank lines. */
export function significant(lines: readonly string[]): string[] {
  return lines.map((line) => line.trim()).filter((line) => line !== '');
}

function commonLines(left: readonly string[], right: readonly string[]): number {
  const counts = new Map<string, number>();
  for (const line of left) counts.set(line, (counts.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of right) {
    const count = counts.get(line) ?? 0;
    if (count > 0) {
      common++;
      counts.set(line, count - 1);
    }
  }
  return common;
}

/** Share of common lines, from 0 to 1, ignoring indentation and blank lines. */
export function similarity(a: readonly string[], b: readonly string[]): number {
  const left = significant(a);
  const right = significant(b);
  if (left.length === 0 || right.length === 0) return 0;
  return (2 * commonLines(left, right)) / (left.length + right.length);
}

/**
 * Like `similarity`, but a few changed lines are also recognized inside the whole
 * function they were moved with.
 */
export function movedSimilarity(a: readonly string[], b: readonly string[]): number {
  const left = significant(a);
  const contained = left.length >= 5 ? commonLines(left, significant(b)) / left.length : 0;
  return Math.max(similarity(a, b), contained);
}
