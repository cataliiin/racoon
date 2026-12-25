import type { TableCell, TableChange } from '../core/formats/csv.ts';
import type { ShownPart } from '../core/formats/markdown.ts';

/** The formatted text and the tables of a block, taken apart into the version before and the one after. */
export type Side = 'old' | 'new';

type Change = 'same' | 'added' | 'removed' | 'changed';

/** Stands where the other version has something of its own. */
export interface Gap { readonly kind: 'gap'; readonly text: string }

const OTHER = { old: 'added', new: 'removed' } as const;

function gapOf(count: number, side: Side, one: string): Gap {
  return { kind: 'gap', text: `${count} ${count === 1 ? one : `${one}s`} ${side === 'new' ? 'deleted' : 'added'} here` };
}

/** Pieces of one version. Where all that changed is in the other one, a mark says so. */
function versionOf<T extends { readonly change: Change }>(pieces: readonly T[], side: Side): (T | Gap)[] {
  const result: (T | Gap)[] = [];
  let [missing, shown] = [0, 0];
  const flush = () => {
    if (missing > 0 && shown === 0) result.push(gapOf(missing, side, 'part'));
    [missing, shown] = [0, 0];
  };
  for (const piece of pieces) {
    if (piece.change === 'same') flush();
    if (piece.change === OTHER[side]) {
      missing++;
      continue;
    }
    if (piece.change !== 'same') shown++;
    result.push(piece);
  }
  flush();
  return result;
}

/** A changed row is there in both versions, so each row that is not here needs its mark. */
function rowsOf<T extends { readonly change: Change }>(rows: readonly T[], side: Side): (T | Gap)[] {
  return rows.flatMap((row, index): (T | Gap)[] => {
    if (row.change !== OTHER[side]) return [row];
    if (rows[index - 1]?.change === row.change) return [];
    const end = rows.findIndex((next, at) => at > index && next.change !== row.change);
    return [gapOf((end < 0 ? rows.length : end) - index, side, 'row')];
  });
}

/** An item with another number has its own in each version. */
function numbered(part: ShownPart, side: Side): ShownPart {
  return side === 'old' && part.oldMarker !== undefined ? { ...part, marker: part.oldMarker } : part;
}

export function documentSide(parts: readonly ShownPart[], side: Side): (ShownPart | Gap)[] {
  return versionOf(parts.map((part) => numbered(part, side)), side);
}

interface Pair { readonly old: readonly ShownPart[]; readonly new: readonly ShownPart[] }

/** Both versions, piece next to piece. Tables and code stay whole, so that they are drawn as one. */
export function documentPairs(parts: readonly ShownPart[]): Pair[] {
  const pairs: { old: ShownPart[]; new: ShownPart[] }[] = [];
  const last: Partial<Record<Side, { part: ShownPart; pair: number }>> = {};
  const place = (row: Partial<Record<Side, ShownPart>>) => {
    let at = pairs.length;
    for (const side of ['old', 'new'] as const) {
      const [part, before] = [row[side], last[side]];
      const isInside = part && before && ['row', 'code', 'html'].includes(part.kind) && before.part.kind === part.kind && !part.first;
      if (isInside) at = Math.min(at, before.pair);
    }
    pairs.push({ old: row.old ? [numbered(row.old, 'old')] : [], new: row.new ? [row.new] : [] });
    const joined = pairs.splice(at);
    pairs.push({ old: joined.flatMap((pair) => pair.old), new: joined.flatMap((pair) => pair.new) });
    for (const side of ['old', 'new'] as const) {
      const [part, before] = [row[side], last[side]];
      if (part) last[side] = { part, pair: at };
      else if (before && before.pair > at) before.pair = at;
    }
  };
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.change === 'same') place({ old: part, new: part });
    else if (part.change === 'added') place({ new: part });
    // A piece comes right before what replaced it.
    else if (parts[index + 1]?.change === 'added') place({ old: part, new: parts[++index]! });
    else place({ old: part });
  }
  return pairs;
}

export interface TableSide {
  readonly head: readonly TableCell[] | null;
  /** A row that only the other version has is null, or a mark in its place. */
  readonly rows: readonly ({ readonly change: Change; readonly line: number; readonly cells: readonly TableCell[] } | Gap | null)[];
  /** Columns that only the other version has. */
  readonly missing: number;
}

export function tableSide({ head, rows }: TableChange, side: Side, isPaired: boolean): TableSide {
  const lines = [...(head ? [head] : []), ...rows.map(({ cells }) => cells)];
  const dropped = new Set(lines.flatMap((cells) => cells.flatMap(({ change }, index) => (change === OTHER[side] ? [index] : []))));
  const cellsOf = (cells: readonly TableCell[]) => cells.filter((_, index) => !dropped.has(index)).map(({ text, change, was }): TableCell =>
    ({ text: side === 'old' ? was ?? text : text, change }));
  const own = rows.map((row) => ({ ...row, line: side === 'old' ? row.oldLine ?? row.line : row.line, cells: cellsOf(row.cells) }));
  return {
    head: head && cellsOf(head),
    rows: isPaired ? own.map((row) => (row.change === OTHER[side] ? null : row)) : rowsOf(own, side),
    missing: dropped.size,
  };
}
