import { HELPER, isFunction, isOnlyCloser, LONGEST_FUNCTION, type Rows, startWithComment } from '../code/functions.ts';
import type { Declaration, Outline } from '../code/syntax.ts';
import { decodeBytes, partLines, type RawLine } from '../diff/parseDiff.ts';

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

type Rowed = readonly [oldRow: number, newRow: number];

/** The rows of the lines that Git kept, in both versions. */
function keptRows(lines: readonly RawLine[]): Rowed[] {
  const kept: Rowed[] = [];
  eachRow(lines, ({ kind }, oldRow, newRow) => {
    if (kind === 'context') kept.push([oldRow, newRow]);
  });
  return kept;
}

/** Goes through a diff with the row of each line in both versions. */
function eachRow(lines: readonly RawLine[], see: (line: RawLine, oldRow: number, newRow: number) => void): void {
  let [oldRow, newRow] = [0, 0];
  for (const line of lines) {
    see(line, oldRow, newRow);
    if (line.kind !== 'added') oldRow++;
    if (line.kind !== 'removed') newRow++;
  }
}

/** Where a function came or went in the middle of other code, that code has two parts in both versions. */
function breaksIn(old: readonly Bit[], now: readonly Bit[], kept: readonly Rowed[]): { old: Set<number>; now: Set<number> } {
  const breaks = { old: new Set<number>(), now: new Set<number>() };
  const [oldRows, newRows] = [rowsOf(old), rowsOf(now)];
  let last: Rowed | null = null;
  for (const [oldRow, newRow] of kept) {
    const [i, j] = [oldRows[oldRow]!, newRows[newRow]!];
    if (old[i]!.unit || now[j]!.unit) continue;
    if (last && last[0] === i && last[1] !== j) breaks.old.add(oldRow);
    if (last && last[0] !== i && last[1] === j) breaks.now.add(newRow);
    last = [i, j];
  }
  return breaks;
}

/** One version of a file, taken apart by function. */
interface Side {
  readonly lines: readonly RawLine[];
  readonly texts: readonly string[];
  readonly units: readonly Unit[];
}

function sideOf(lines: readonly RawLine[], other: 'added' | 'removed', outline: Outline, before: Outline): Side {
  const own = lines.filter(({ kind }) => kind !== other);
  return { lines: own, texts: own.map(({ raw }) => decodeBytes(raw)), units: unitsOf(outline, before) };
}

/** Groups from one to another, tied by lines that Git kept in the wrong one. */
interface Tie { first: number; last: number; moved: Rowed[] }

/** @param groupOf the group of an old row, and of a new one */
function tiesOf(kept: readonly Rowed[], groupOf: (row: Rowed) => Rowed): Tie[] {
  const ties: Tie[] = [];
  for (const line of kept) {
    const [from, to] = groupOf(line);
    if (from === to) continue;
    const tie = { first: Math.min(from, to), last: Math.max(from, to), moved: [line] };
    while (ties.length > 0 && ties.at(-1)!.last >= tie.first) {
      const above = ties.pop()!;
      [tie.first, tie.last, tie.moved] = [Math.min(above.first, tie.first), Math.max(above.last, tie.last), [...above.moved, ...tie.moved]];
    }
    ties.push(tie);
  }
  return ties;
}

/**
 * Compares the groups of a tie again, each with its own old version.
 * Null when they are better left as Git shows them: most of the code only moved, or it is not in functions.
 */
function compareAgain({ moved }: Tie, groups: readonly Group[], groupOf: (row: Rowed) => Rowed, old: Side, now: Side): Map<number, RawLine[]> | null {
  const real = moved.filter(([oldRow]) => !isOnlyCloser(old.texts[oldRow]!)).map(groupOf);
  const isBetweenFunctions = real.every(([from, to]) => {
    const [a, b] = [groups[from]!, groups[to]!];
    return (a.isPair || b.isPair) && [...a.old, ...b.now].every(({ unit }) => unit !== null);
  });
  if (!isBetweenFunctions) return null;
  const linesOf = (bits: readonly Bit[], { lines }: Side) => (bits.length === 0 ? [] : lines.slice(bits[0]!.start, bits.at(-1)!.end));
  const parts = new Map(moved.flatMap(groupOf).map((index) => [index, groups[index]!] as const)
    .map(([index, group]) => [index, partLines(linesOf(group.old, old), linesOf(group.now, now))]));
  const isWorth = [...parts].every(([index, part]) => {
    if (!groups[index]!.isPair) return true;
    const lost = real.filter((tied) => tied.includes(index)).length;
    const stayed = part.filter(({ kind, raw }) => kind === 'context' && !isOnlyCloser(decodeBytes(raw))).length;
    return lost <= Math.max(FEW_MOVED, stayed);
  });
  return isWorth ? parts : null;
}

/**
 * Whether a function came or went between blank lines that Git kept, so that they are now below another one.
 * They can stay with it only as the last lines of the function above; anywhere else the order would change.
 */
function isAroundBlankLines({ first, last, moved }: Tie, groups: readonly Group[], old: Side): boolean {
  const [above, below] = [groups[first]!, groups[last]!];
  const isGone = below.now.length === 0;
  if (last !== first + 1 || (!isGone && below.old.length > 0) || moved.some(([oldRow]) => old.texts[oldRow]!.trim() !== '')) return false;
  const end = (isGone ? above.now : above.old).at(-1)?.end;
  return end !== undefined && moved.every(([oldRow, newRow], index) => (isGone ? newRow : oldRow) === end - moved.length + index);
}

/** Below the last function of a file or a class, one that is new, or gone, has the blank line above it. */
function moveBlankLines(parts: readonly RawLine[][]): void {
  const filled = parts.filter(({ length }) => length > 0);
  filled.forEach((part, index) => {
    const next = filled[index + 1];
    const { kind } = part.at(-1)!;
    if (!next || kind === 'context' || next.some((line) => line.kind !== kind) || part.every((line) => line.kind === kind)) return;
    while (part.at(-1)!.kind === kind && part.at(-1)!.raw.trim() === '') next.unshift(part.pop()!);
  });
}

/** Whether each line of a diff is in a function of its own version. */
function insideOf(lines: readonly RawLine[], old: Side, now: Side): boolean[] {
  const rowsIn = ({ units, lines: all }: Side) => {
    const inside = new Uint8Array(all.length);
    units.forEach(({ start, end }) => inside.fill(1, start, end));
    return inside;
  };
  const [wasInside, isInside] = [rowsIn(old), rowsIn(now)];
  const found: boolean[] = [];
  eachRow(lines, ({ kind }, oldRow, newRow) => found.push((kind === 'added' ? isInside[newRow] : wasInside[oldRow]) === 1));
  return found;
}

/**
 * Sorts the changes of a file by function. Git compares lines, and does not know that the brace it
 * keeps was the end of one function and is now the end of another. Such functions are compared
 * again, each with its own old version, unless most of the code has only moved between them.
 * @param lines the whole file as one diff
 */
export function pairFunctions(lines: readonly RawLine[], outline: Outline, before: Outline): Paired {
  const [old, now] = [sideOf(lines, 'added', before, outline), sideOf(lines, 'removed', outline, before)];
  const kept = keptRows(lines);
  const breaks = breaksIn(bitsOf(old.units, old.texts), bitsOf(now.units, now.texts), kept);
  const groups = groupsOf(bitsOf(old.units, old.texts, breaks.old), bitsOf(now.units, now.texts, breaks.now), kept);
  const groupRows = (side: 'old' | 'now') => groups.flatMap((group, index) =>
    group[side].flatMap(({ start, end }) => Array.from({ length: end - start }, () => index)));
  const [oldGroups, newGroups] = [groupRows('old'), groupRows('now')];
  const groupOf = ([oldRow, newRow]: Rowed): Rowed => [oldGroups[oldRow]!, newGroups[newRow]!];

  const again = new Map<number, RawLine[]>();
  /** For each group, the first of those it has to stay with. */
  const together = groups.map((_, index) => index);
  /** The groups of lines that stay as Git shows them, by their old row. */
  const stays = new Map<number, number>();
  const changes = groups.map(() => 0);
  eachRow(lines, ({ kind }, oldRow, newRow) => {
    if (kind !== 'context') changes[kind === 'added' ? newGroups[newRow]! : oldGroups[oldRow]!]!++;
  });
  for (const tie of tiesOf(kept, groupOf)) {
    const parts = compareAgain(tie, groups, groupOf, old, now);
    const changed = parts && [...parts.values()].flat().filter(({ kind }) => kind !== 'context').length;
    // Comparing again would take a blank line out and put it back.
    if (changed !== null && changed > changes[tie.first]! + changes[tie.last]! && isAroundBlankLines(tie, groups, old)) {
      tie.moved.forEach(([oldRow]) => stays.set(oldRow, tie.last));
    } else if (parts) parts.forEach((part, index) => again.set(index, part));
    else together.fill(tie.first, tie.first, tie.last + 1);
  }

  const sorted = groups.map((_, index) => again.get(index) ?? []);
  eachRow(lines, (line, oldRow, newRow) => {
    const own = line.kind === 'added' ? newGroups[newRow]! : (line.kind === 'context' ? stays.get(oldRow) : undefined) ?? oldGroups[oldRow]!;
    const index = together[own]!;
    if (!again.has(index)) sorted[index]!.push(line);
  });
  moveBlankLines(sorted);
  const paired = sorted.flat();
  return { lines: paired, groups: sorted.flatMap((part, index) => part.map(() => index)), inside: insideOf(paired, old, now) };
}
