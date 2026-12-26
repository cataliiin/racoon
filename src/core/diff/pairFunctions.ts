import { decodeBytes, partLines, type RawLine } from './parseDiff.ts';
import { HELPER, isFunction, isOnlyCloser, LONGEST_FUNCTION, type Rows, startWithComment } from './splitFile.ts';
import type { Declaration, Outline } from './syntax.ts';

/** A function with the comment above it. Those inside another one are a part of it. */
interface Unit extends Rows { readonly key: string }
/** Rows next to each other that belong together: a function, or the code between two of them. */
interface Bit extends Rows { readonly unit: Unit | null }
/** What some rows became. Both lists have bits next to each other, and one of them may be empty. */
interface Group { readonly old: readonly Bit[]; readonly now: readonly Bit[]; readonly isPair: boolean }

export interface Paired {
  readonly lines: RawLine[];
  /** For each line, the number of its group. Changes in different groups can be taken apart. */
  readonly groups: readonly number[];
  /** Whether each line is in a function, which is complete in both versions, and not between two. */
  readonly inside: readonly boolean[];
}

/** This many lines may always move to another function. More of them have to be fewer than those that stay. */
const FEW_MOVED = 4;

const keyOf = ({ name, parent }: Declaration): string => `${parent ? `${keyOf(parent)}/` : ''}${name}`;
const lengthOf = ({ start, end }: Declaration) => end - start + 1;

function allOf(declarations: readonly Declaration[]): Declaration[] {
  return declarations.flatMap((declaration) => [declaration, ...allOf(declaration.children)]);
}

/** @param other the other version of the file */
function unitsOf(outline: Outline, other: Outline): Unit[] {
  const others = new Map(allOf(other.declarations).map((declaration) => [keyOf(declaration), declaration]));
  const inside = (declarations: readonly Declaration[]): Unit[] => declarations.flatMap((declaration) => {
    const key = keyOf(declaration);
    const match = others.get(key);
    // Inside a call or a condition it is a part of what is around it.
    if (!declaration.direct) return [];
    // A short class that is new, or gone, is read like a function.
    const isWhole = isFunction(declaration) ||
      (['class', 'suite'].includes(declaration.kind) && !match && lengthOf(declaration) <= LONGEST_FUNCTION);
    if (!isWhole) return inside(declaration.children);
    // On one or two lines there is nothing to read for itself.
    if (Math.max(lengthOf(declaration), match ? lengthOf(match) : 0) < HELPER) return [];
    return [{ key, start: startWithComment(outline, declaration), end: declaration.end + 1 }];
  });
  return inside(outline.declarations);
}

/** Which bit each row is in. */
function rowsOf(bits: readonly Bit[]): number[] {
  return bits.flatMap(({ start, end }, index) => Array.from({ length: end - start }, () => index));
}

/** @param breaks rows where the code between two functions is taken apart too */
function bitsOf(units: readonly Unit[], texts: readonly string[], breaks: ReadonlySet<number> = new Set()): Bit[] {
  const bits: { unit: Unit | null; start: number; end: number }[] = [];
  let next = 0;
  texts.forEach((text, row) => {
    while (next < units.length && units[next]!.end <= row) next++;
    const unit = units[next] && units[next]!.start <= row ? units[next]! : null;
    const last = bits.at(-1);
    // Blank lines stay with what is above.
    const isSame = last && (last.unit === unit || (unit === null && text.trim() === '')) && !breaks.has(row);
    if (isSame) last.end = row + 1;
    else bits.push({ unit, start: row, end: row + 1 });
  });
  return bits;
}

/** Pairs each function with its old version by name, and the code between them by the lines that stayed. */
function groupsOf(old: readonly Bit[], now: readonly Bit[], kept: readonly (readonly [number, number])[]): Group[] {
  const [oldRows, newRows] = [rowsOf(old), rowsOf(now)];
  const isPair = (i: number, j: number) => old[i]!.unit?.key === now[j]!.unit?.key;
  const anchors: [number, number][] = [];
  for (const [oldRow, newRow] of kept) {
    const [i, j] = [oldRows[oldRow]!, newRows[newRow]!];
    const last = anchors.at(-1) ?? [-1, -1];
    if (i > last[0] && j > last[1] && isPair(i, j)) anchors.push([i, j]);
  }
  // Those that have no line in common are told by their names alone.
  const named = (bits: readonly Bit[]) => {
    const found = new Map<string, number | null>();
    bits.forEach(({ unit }, index) => unit && found.set(unit.key, found.has(unit.key) ? null : index));
    return found;
  };
  const [oldNames, newNames] = [named(old), named(now)];
  for (const [key, i] of oldNames) {
    const j = newNames.get(key);
    if (i === null || j === null || j === undefined) continue;
    const at = anchors.findIndex(([from]) => from >= i);
    const [above, below] = at === -1 ? [anchors.at(-1), undefined] : [anchors[at - 1], anchors[at]];
    if (below?.[0] === i || (above && above[1] >= j) || (below && below[1] <= j)) continue;
    anchors.splice(at === -1 ? anchors.length : at, 0, [i, j]);
  }

  const groups: Group[] = [];
  let [i, j] = [0, 0];
  const between = (from: readonly Bit[], to: readonly Bit[]) => {
    // Nobody knows which of the old ones became which of the new ones.
    if (from.length > 0 && to.length > 0) groups.push({ old: from, now: to, isPair: false });
    else {
      from.forEach((bit) => groups.push({ old: [bit], now: [], isPair: false }));
      to.forEach((bit) => groups.push({ old: [], now: [bit], isPair: false }));
    }
  };
  for (const [from, to] of anchors) {
    between(old.slice(i, from), now.slice(j, to));
    groups.push({ old: [old[from]!], now: [now[to]!], isPair: true });
    [i, j] = [from + 1, to + 1];
  }
  between(old.slice(i), now.slice(j));
  return groups;
}

/**
 * Sorts the changes of a file by function. Git compares lines, and does not know that the brace it
 * keeps was the end of one function and is now the end of another. Such functions are compared
 * again, each with its own old version, unless most of the code has only moved between them.
 * @param lines the whole file as one diff
 */
export function pairFunctions(lines: readonly RawLine[], outline: Outline, before: Outline): Paired {
  const [oldLines, newLines] = [lines.filter(({ kind }) => kind !== 'added'), lines.filter(({ kind }) => kind !== 'removed')];
  const [oldTexts, newTexts] = [oldLines, newLines].map((some) => some.map(({ raw }) => decodeBytes(raw))) as [string[], string[]];
  const [oldUnits, newUnits] = [unitsOf(before, outline), unitsOf(outline, before)];
  const kept: [number, number][] = [];
  let [oldRow, newRow] = [0, 0];
  for (const { kind } of lines) {
    if (kind === 'context') kept.push([oldRow, newRow]);
    if (kind !== 'added') oldRow++;
    if (kind !== 'removed') newRow++;
  }

  // Where a function came or went in the middle of other code, that code has two parts in both versions.
  const [oldBreaks, newBreaks] = [new Set<number>(), new Set<number>()];
  const [oldFirst, newFirst] = [bitsOf(oldUnits, oldTexts), bitsOf(newUnits, newTexts)];
  const [oldIn, newIn] = [rowsOf(oldFirst), rowsOf(newFirst)];
  let last: [number, number] | null = null;
  for (const [from, to] of kept) {
    const [i, j] = [oldIn[from]!, newIn[to]!];
    if (oldFirst[i]!.unit || newFirst[j]!.unit) continue;
    if (last && last[0] === i && last[1] !== j) oldBreaks.add(from);
    if (last && last[0] !== i && last[1] === j) newBreaks.add(to);
    last = [i, j];
  }

  const found = groupsOf(bitsOf(oldUnits, oldTexts, oldBreaks), bitsOf(newUnits, newTexts, newBreaks), kept);
  const inGroup = (side: 'old' | 'now') => found.flatMap((group, index) =>
    group[side].flatMap(({ start, end }) => Array.from({ length: end - start }, () => index)));
  const [oldGroups, newGroups] = [inGroup('old'), inGroup('now')];

  // Lines that Git kept, but in another function, tie the groups from one to the other.
  const moved = kept.filter(([from, to]) => oldGroups[from] !== newGroups[to]);
  const ties: { first: number; last: number; moved: [number, number][] }[] = [];
  for (const line of moved) {
    const [first, end] = [oldGroups[line[0]]!, newGroups[line[1]]!].sort((a, b) => a - b) as [number, number];
    const tie = { first, last: end, moved: [line] };
    while (ties.length > 0 && ties.at(-1)!.last >= tie.first) {
      const above = ties.pop()!;
      [tie.first, tie.last, tie.moved] = [Math.min(above.first, tie.first), Math.max(above.last, tie.last), [...above.moved, ...tie.moved]];
    }
    ties.push(tie);
  }
  const says = (row: number) => !isOnlyCloser(oldTexts[row]!);
  const linesOf = (bits: readonly Bit[], all: readonly RawLine[]) => (bits.length === 0 ? [] : all.slice(bits[0]!.start, bits.at(-1)!.end));
  const again = new Map<number, RawLine[]>();
  /** The first of the groups that stay together. */
  const together = found.map((_, index) => index);
  for (const tie of ties) {
    const real = tie.moved.filter(([from]) => says(from));
    const isBetweenFunctions = real.every(([from, to]) => {
      const [a, b] = [found[oldGroups[from]!]!, found[newGroups[to]!]!];
      return (a.isPair || b.isPair) && [...a.old, ...b.now].every(({ unit }) => unit !== null);
    });
    const parts = new Map([...new Set(tie.moved.flatMap(([from, to]) => [oldGroups[from]!, newGroups[to]!]))]
      .map((index) => [index, partLines(linesOf(found[index]!.old, oldLines), linesOf(found[index]!.now, newLines))]));
    const isWorth = isBetweenFunctions && [...parts].every(([index, part]) => {
      if (!found[index]!.isPair) return true;
      const lost = real.filter(([from, to]) => oldGroups[from] === index || newGroups[to] === index).length;
      const stayed = part.filter(({ kind, raw }) => kind === 'context' && !isOnlyCloser(decodeBytes(raw))).length;
      return lost <= Math.max(FEW_MOVED, stayed);
    });
    if (isWorth) parts.forEach((part, index) => again.set(index, part));
    else for (let index = tie.first; index <= tie.last; index++) together[index] = tie.first;
  }

  const sorted: RawLine[][] = found.map(() => []);
  [oldRow, newRow] = [0, 0];
  for (const line of lines) {
    const index = together[line.kind === 'added' ? newGroups[newRow]! : oldGroups[oldRow]!]!;
    if (line.kind !== 'added') oldRow++;
    if (line.kind !== 'removed') newRow++;
    if (!again.has(index)) sorted[index]!.push(line);
  }
  again.forEach((part, index) => { sorted[index] = part; });
  // Below the last function of a file or a class, one that is new, or gone, has the blank line above it.
  const filled = sorted.filter(({ length }) => length > 0);
  filled.forEach((part, index) => {
    const next = filled[index + 1];
    const { kind } = part.at(-1)!;
    if (!next || kind === 'context' || next.some((line) => line.kind !== kind) || part.every((line) => line.kind === kind)) return;
    while (part.at(-1)!.kind === kind && part.at(-1)!.raw.trim() === '') next.unshift(part.pop()!);
  });
  const paired = sorted.flat();
  const isInside = (units: readonly Unit[]) => {
    const rows = new Set(units.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, index) => start + index)));
    return (row: number) => rows.has(row);
  };
  const [wasInside, isNowInside] = [isInside(oldUnits), isInside(newUnits)];
  [oldRow, newRow] = [0, 0];
  const inside = paired.map(({ kind }) => {
    const is = kind === 'added' ? isNowInside(newRow) : wasInside(oldRow);
    if (kind !== 'added') oldRow++;
    if (kind !== 'removed') newRow++;
    return is;
  });
  return { lines: paired, groups: sorted.flatMap((part, index) => part.map(() => index)), inside };
}
