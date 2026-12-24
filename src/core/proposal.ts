import type { Block, DiffLine } from './types.ts';

/** A change the user made in the same file, away from the block: an import, for example. */
export interface OutsideChange {
  /** First line it replaces in the original file, from 1. */
  readonly line: number;
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

export interface Region {
  readonly start: number;
  readonly end: number;
}

/** Follows a part of a text, given by offsets, through one edit. */
export function shiftRegion(
  { start, end }: Region,
  edit: { offset: number; length: number; text: string },
): Region {
  const editEnd = edit.offset + edit.length;
  const delta = edit.text.length - edit.length;
  const typedAtStart = edit.length === 0 && edit.offset === start;
  if (editEnd <= start && !typedAtStart) return { start: start + delta, end: end + delta };
  if (edit.offset > end) return { start, end };
  return { start: Math.min(start, edit.offset), end: Math.max(end, editEnd) + delta };
}

export function linesOf(text: string): string[] {
  const lines = text.replace(/^\ufeff/, '').split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** The parts that differ, in order. `from` is added to the line numbers. */
function changedParts(before: readonly string[], after: readonly string[], from: number): OutsideChange[] {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head && tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  if (a.length === 0 && b.length === 0) return [];
  const start = from + head + 1;
  // Far too much to compare line by line: one large part is still correct.
  if (a.length * b.length > 4_000_000) return [{ line: start, removed: a, added: b }];

  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1]! + 1
          : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const parts: OutsideChange[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const [fromA, fromB] = [i, j];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) i++;
      else j++;
    }
    parts.push({ line: start + fromA, removed: a.slice(fromA, i), added: b.slice(fromB, j) });
  }
  return parts;
}

/** Both versions as one list, with line numbers counted from 1. */
export function compareLines(before: readonly string[], after: readonly string[]): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  const same = (until: number) => {
    while (oldNo < until) lines.push({ kind: 'context', text: before[oldNo - 1]!, oldNo: oldNo++, newNo: newNo++ });
  };
  for (const { line, removed, added } of changedParts(before, after, 0)) {
    same(line);
    for (const text of removed) lines.push({ kind: 'removed', text, oldNo: oldNo++ });
    for (const text of added) lines.push({ kind: 'added', text, newNo: newNo++ });
  }
  same(before.length + 1);
  return lines;
}

export interface Written {
  /** The user's version of the block. Empty: the block is deleted. */
  readonly code: string;
  readonly lines: readonly string[];
  readonly outside: readonly OutsideChange[];
}

/**
 * Reads the user's version out of an edited file.
 * @param place the block in the original text, lines counted from 0
 * @param region the block in the edited text, as followed by `shiftRegion`
 */
export function readWritten(
  original: string,
  edited: string,
  place: { start: number; count: number },
  region: Region,
): Written {
  const before = linesOf(original);
  const after = linesOf(edited);
  const lineAt = (offset: number) => edited.slice(0, offset).split('\n').length - 1;
  const first = lineAt(region.start);
  const read = (count: number): Written => {
    const lines = after.slice(first, first + count);
    return {
      code: lines.join('\n'),
      lines,
      outside: [
        ...changedParts(before.slice(0, place.start), after.slice(0, first), 0),
        ...changedParts(before.slice(place.start + place.count), after.slice(first + count), place.start + place.count),
      ],
    };
  };
  // A line break at the edge may belong to the block or to what follows: the reading
  // that leaves the rest of the file alone is the right one.
  const last = lineAt(region.end);
  const count = region.end > region.start ? last - first + 1 : after[first] === '' ? 1 : 0;
  const whole = read(count);
  const edge = count > 0 && (region.end === region.start || edited[region.end - 1] === '\n');
  if (!edge) return whole;
  const without = read(count - 1);
  return whole.outside.length <= without.outside.length ? whole : without;
}

/**
 * Puts other code in the place of the block and leaves the lines around it alone.
 * @param first the line where the block starts in the edited text, from 0, and `count` how many it has there
 */
export function replaceBlock(
  edited: string, { first, count }: { first: number; count: number }, code: string,
): { offset: number; length: number; text: string; region: Region } {
  const lines = edited.split('\n');
  const offset = lines.slice(0, first).reduce((sum, line) => sum + line.length + 1, 0);
  const block = lines.slice(first, first + count).join('\n');
  const isLast = first + count >= lines.length;
  const region = { start: offset, end: offset + code.length };
  // Without lines there is no line break either, on one side or the other.
  if (count === 0 && code !== '') {
    return isLast && first > 0
      ? { offset: offset - 1, length: 0, text: `\n${code}`, region }
      : { offset, length: 0, text: edited === '' ? code : `${code}\n`, region };
  }
  // At the end an empty line stays, to show where the block was.
  if (count > 0 && code === '' && !isLast) return { offset, length: block.length + 1, text: '', region };
  return { offset, length: block.length, text: code, region };
}

/** Makes a range of lines longer until no change is only partly inside. */
export function widerRange(from: number, to: number, changes: readonly OutsideChange[]): readonly [number, number] {
  for (const { line, removed } of [...changes, ...changes]) {
    const last = line + removed.length - 1;
    if (removed.length === 0 || line > to || last < from) continue;
    from = Math.min(from, line);
    to = Math.max(to, last);
  }
  return [from, to];
}

/** Some lines of a file, the first one being `from`, with the changes that fall among them already made. */
export function withChanges(
  lines: readonly string[], from: number, changes: readonly OutsideChange[],
): { lines: string[]; left: OutsideChange[] } {
  const isInside = ({ line, removed }: OutsideChange) => line >= from && line + removed.length <= from + lines.length;
  const result = [...lines];
  for (const { line, removed, added } of changes.filter(isInside).sort((a, b) => b.line - a.line)) {
    result.splice(line - from, removed.length, ...added);
  }
  return { lines: result, left: changes.filter((change) => !isInside(change)) };
}

/** Where the changes away from the block are in the edited text, lines counted from 0. */
export function placesElsewhere(
  place: { start: number; count: number }, { lines, outside }: Pick<Written, 'lines' | 'outside'>,
): { start: number; count: number }[] {
  const block = { newStart: place.count === 0 ? place.start : place.start + 1, newCount: place.count };
  return placesAfter(block, lines, outside).reversed.map(({ line, removed }) => ({ start: line - 1, count: removed.length }));
}

/** Where everything ends up once the block and the outside changes are written. */
export function placesAfter(
  block: Pick<Block, 'newStart' | 'newCount'>,
  lines: readonly string[],
  outside: readonly OutsideChange[],
): { first: number; added: Map<number, string>; reversed: OutsideChange[] } {
  const start = block.newCount === 0 ? block.newStart + 1 : block.newStart;
  const added = new Map<number, string>();
  const reversed: OutsideChange[] = [];
  let shift = 0;
  let first = start;
  let passed = false;
  for (const change of [...outside].sort((a, b) => a.line - b.line)) {
    if (!passed && change.line >= start + block.newCount) {
      first = start + shift;
      shift += lines.length - block.newCount;
      passed = true;
    }
    change.added.forEach((line, index) => added.set(change.line + shift + index, line));
    reversed.push({ line: change.line + shift, removed: change.added, added: change.removed });
    shift += change.added.length - change.removed.length;
  }
  if (!passed) first = start + shift;
  return { first, added, reversed };
}
