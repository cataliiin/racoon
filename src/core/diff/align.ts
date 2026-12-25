/** Steps that turn one list into the other: both, only the old or only the new item. Null when they are too long. */
export function align<T>(a: readonly T[], b: readonly T[], keyOf: (item: T) => string): [T | null, T | null][] | null {
  const keysA = a.map(keyOf);
  const keysB = b.map(keyOf);
  let from = 0;
  while (from < a.length && from < b.length && keysA[from] === keysB[from]) from++;
  let tail = 0;
  while (tail < Math.min(a.length, b.length) - from && keysA.at(-1 - tail) === keysB.at(-1 - tail)) tail++;
  const [height, width] = [a.length - from - tail, b.length - from - tail];
  if (height * width > 4_000_000) return null;
  const common = new Uint32Array((height + 1) * (width + 1));
  const at = (i: number, j: number) => i * (width + 1) + j;
  const same = (i: number, j: number) => keysA[from + i] === keysB[from + j];
  for (let i = height - 1; i >= 0; i--) {
    for (let j = width - 1; j >= 0; j--) {
      common[at(i, j)] = same(i, j) ? common[at(i + 1, j + 1)]! + 1 : Math.max(common[at(i + 1, j)]!, common[at(i, j + 1)]!);
    }
  }
  const steps: [T | null, T | null][] = Array.from({ length: from }, (_, index) => [a[index]!, b[index]!]);
  let [i, j] = [0, 0];
  while (i < height || j < width) {
    if (i < height && j < width && same(i, j)) steps.push([a[from + i++]!, b[from + j++]!]);
    else if (j >= width || (i < height && common[at(i + 1, j)]! >= common[at(i, j + 1)]!)) steps.push([a[from + i++]!, null]);
    else steps.push([null, b[from + j++]!]);
  }
  for (let left = tail; left > 0; left--) steps.push([a.at(-left)!, b.at(-left)!]);
  return steps;
}

/** Like `align`; for lists that are too long, everything old goes and everything new comes. */
export function alignAll<T>(a: readonly T[], b: readonly T[], keyOf: (item: T) => string): (readonly [T | null, T | null])[] {
  return align(a, b, keyOf) ?? [...a.map((item) => [item, null] as const), ...b.map((item) => [null, item] as const)];
}
