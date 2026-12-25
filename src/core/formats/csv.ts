import { align } from '../diff/align.ts';
import type { DiffLine } from '../types.ts';

/** One row of a file with separated values. Lines are counted from 1, the end is not included. */
interface TableRecord { readonly start: number; readonly end: number; readonly cells: readonly string[] }

export interface Table {
  readonly records: readonly TableRecord[];
  /** The first record, when it looks like the names of the columns. */
  readonly header: TableRecord | null;
}

type CellChange = 'same' | 'added' | 'removed' | 'changed';

export interface TableCell {
  readonly text: string;
  readonly change: CellChange;
  /** The text from before, for one that changed. */
  readonly was?: string;
}

interface TableRow {
  readonly change: CellChange;
  /** In the new file, or in the old one when it was removed. */
  readonly line: number;
  /** In the old file, when both have the row. */
  readonly oldLine?: number;
  readonly cells: readonly TableCell[];
}

export interface TableChange {
  readonly head: readonly TableCell[] | null;
  readonly rows: readonly TableRow[];
  /** How many changed lines have nothing to show for it. */
  readonly hidden: number;
}

export function isTable(path: string): boolean {
  return /\.(?:csv|tsv)$/i.test(path);
}

function separatorOf(source: string): string {
  const counts = new Map([[',', 0], [';', 0], ['\t', 0], ['|', 0]]);
  let quoted = false;
  for (const letter of source) {
    if (letter === '"') quoted = !quoted;
    else if (letter === '\n' && !quoted) break;
    else if (!quoted && counts.has(letter)) counts.set(letter, counts.get(letter)! + 1);
  }
  return [...counts].reduce((best, next) => (next[1] > best[1] ? next : best))[0];
}

const NUMBER = /^[\s$€£]*[-+]?\d[\d\s.,:/%TZ+-]*$/;

/** Null when a quote never ends, because then nobody knows where the cells are. */
export function readTable(path: string, source: string): Table | null {
  const text = source.startsWith('\ufeff') ? source.slice(1) : source;
  const separator = /\.tsv$/i.test(path) ? '\t' : separatorOf(text);
  const records: TableRecord[] = [];
  let [at, line] = [0, 1];
  while (at < text.length) {
    const start = line;
    const cells: string[] = [];
    let isBlank = true;
    for (let ended = false; !ended;) {
      let cell = '';
      if (text[at] === '"') {
        isBlank = false;
        at++;
        for (;;) {
          const quote = text.indexOf('"', at);
          if (quote === -1) return null;
          cell += text.slice(at, quote);
          at = quote + 1;
          if (text[at] !== '"') break;
          cell += '"';
          at++;
        }
        line += cell.split('\n').length - 1;
      }
      const from = at;
      while (at < text.length && text[at] !== separator && text[at] !== '\n') at++;
      const isLast = text[at] !== separator;
      const rest = text.slice(from, at);
      cells.push(cell + (isLast ? rest.replace(/\r$/, '') : rest));
      if (isLast) {
        ended = true;
        line++;
      }
      at++;
    }
    if (cells.length > 1 || cells[0] !== '') isBlank = false;
    if (!isBlank) records.push({ start, end: line, cells });
  }
  const first = records[0];
  const isHeader = first && first.cells.some((cell) => cell.trim() !== '') && !first.cells.some((cell) => NUMBER.test(cell));
  return { records, header: isHeader ? first : null };
}

/** Where a column is in each version; null where it does not exist. */
interface Column { readonly old: number | null; readonly now: number | null }

function columnsOf(old: readonly string[], now: readonly string[]): Column[] {
  const steps = align([...old.keys()].map((index) => [index, old[index]!] as const), [...now.keys()].map((index) => [index, now[index]!] as const), ([, name]) => name)
    ?? [];
  const columns: Column[] = [];
  let [removed, added]: [number[], number[]] = [[], []];
  const flush = () => {
    // As many gone as new in the same place: they only have other names.
    if (removed.length === added.length) removed.forEach((index, place) => columns.push({ old: index, now: added[place]! }));
    else columns.push(...removed.map((index) => ({ old: index, now: null })), ...added.map((index) => ({ old: null, now: index })));
    [removed, added] = [[], []];
  };
  for (const [from, to] of steps) {
    if (from && to) {
      flush();
      columns.push({ old: from[0], now: to[0] });
    } else if (from) removed.push(from[0]);
    else added.push(to![0]);
  }
  flush();
  return columns;
}

/** How far a changed row is looked for among the new ones. */
const REACH = 50;

type Step = readonly [old: TableRecord | null, now: TableRecord | null];

/** Pairs the rows that are versions of each other. */
function pairRows(removed: readonly TableRecord[], added: readonly TableRecord[], shared: readonly Column[]): Step[] {
  const likeness = (old: TableRecord, now: TableRecord) => {
    const pairs = shared.map((column) => [old.cells[column.old!] ?? '', now.cells[column.now!] ?? ''] as const).filter(([a, b]) => a !== '' || b !== '');
    const ratio = pairs.filter(([a, b]) => a === b).length / Math.max(pairs.length, 1);
    const [first] = pairs;
    // The first column often says which row it is.
    return ratio >= 0.5 || (ratio >= 0.25 && first && first[0] === first[1]) ? ratio : 0;
  };
  const steps: Step[] = [];
  let next = 0;
  for (const old of removed) {
    let best = { index: -1, ratio: 0 };
    for (let index = next; index < Math.min(added.length, next + REACH) && best.ratio < 1; index++) {
      const ratio = likeness(old, added[index]!);
      if (ratio > best.ratio) best = { index, ratio };
    }
    if (best.index === -1) steps.push([old, null]);
    else {
      while (next < best.index) steps.push([null, added[next++]!]);
      steps.push([old, added[next++]!]);
    }
  }
  while (next < added.length) steps.push([null, added[next++]!]);
  return steps;
}

/** The rows on some lines of a change, with the cells that changed in them. */
export function tableChange(before: Table | null, after: Table | null, lines: readonly Pick<DiffLine, 'kind' | 'text' | 'oldNo' | 'newNo'>[]): TableChange {
  const finder = (table: Table | null) => (line: number | undefined): TableRecord | undefined => {
    if (!table || line === undefined) return undefined;
    // Files can be long and have many blocks, so each line is looked up in the ordered list.
    let [low, high] = [0, table.records.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (table.records[middle]!.end <= line) low = middle + 1;
      else high = middle;
    }
    const record = table.records[low];
    return record && record.start <= line ? record : undefined;
  };
  const [oldAt, newAt] = [finder(before), finder(after)];
  const old = [...new Set(lines.flatMap((line) => (line.kind === 'added' ? [] : oldAt(line.oldNo) ?? [])))];
  const now = [...new Set(lines.flatMap((line) => (line.kind === 'removed' ? [] : newAt(line.newNo) ?? [])))];

  // One version with names and one without cannot be compared by them.
  const named = (!before || before.header !== null) && (!after || after.header !== null) && (before ?? after) !== null;
  const [oldHeader, newHeader] = named ? [before?.header ?? null, after?.header ?? null] : [null, null];
  const namesOf = (header: TableRecord | null, records: readonly TableRecord[]) => {
    const width = records.reduce((most, { cells }) => Math.max(most, cells.length), header?.cells.length ?? 0);
    return Array.from({ length: width }, (_, index) => header?.cells[index] ?? '');
  };
  const [oldNames, newNames] = [namesOf(oldHeader, old), namesOf(newHeader, now)];
  // A new or deleted file has no other columns to compare with.
  const alone = !before || !after;
  const columns = alone ? (after ? newNames : oldNames).map((_, index) => ({ old: index, now: index })) : columnsOf(oldNames, newNames);
  const shared = columns.filter((column) => column.old !== null && column.now !== null);

  const cellsOf = (from: readonly string[] | null, to: readonly string[] | null): TableCell[] => columns.map((column) => {
    const was = column.old === null ? null : from?.[column.old] ?? '';
    const is = column.now === null ? null : to?.[column.now] ?? '';
    if (!from || !to) return { text: (from ? was : is) ?? '', change: 'same' };
    if (was === null) return { text: is!, change: 'added' };
    if (is === null) return { text: was, change: 'removed' };
    return was === is ? { text: is, change: 'same' } : { text: is, change: 'changed', was };
  });
  const isMarked = (cells: readonly TableCell[]) => cells.some(({ change }) => change !== 'same');

  const visible = new Set<TableRecord>();
  const rows: TableRow[] = [];
  const show = ([from, to]: Step) => {
    const cells = cellsOf(from?.cells ?? null, to?.cells ?? null);
    const change = !from ? 'added' : !to ? 'removed' : cells.some((cell) => cell.change === 'changed') ? 'changed' : 'same';
    if (change !== 'same' || isMarked(cells)) for (const record of [from, to]) if (record) visible.add(record);
    rows.push({ change, line: (to ?? from)!.start, ...(from && to && { oldLine: from.start }), cells });
  };
  const keyOf = (side: 'old' | 'now') => ({ cells }: TableRecord) => JSON.stringify(shared.map((column) => cells[column[side]!] ?? ''));
  const body = (records: readonly TableRecord[], header: TableRecord | null) => records.filter((record) => record !== header);
  const [oldRows, newRows] = [body(old, oldHeader), body(now, newHeader)];
  const [oldKey, newKey] = [keyOf('old'), keyOf('now')];
  const steps = align<{ record: TableRecord; key: string }>(
    oldRows.map((record) => ({ record, key: oldKey(record) })), newRows.map((record) => ({ record, key: newKey(record) })), ({ key }) => key);
  let [removed, added]: [TableRecord[], TableRecord[]] = steps ? [[], []] : [oldRows, newRows];
  const flush = () => {
    pairRows(removed, added, shared).forEach(show);
    [removed, added] = [[], []];
  };
  for (const [from, to] of steps ?? []) {
    if (from && to) {
      flush();
      show([from.record, to.record]);
    } else if (from) removed.push(from.record);
    else added.push(to!.record);
  }
  flush();

  let head: TableCell[] | null = null;
  if (oldHeader || newHeader) {
    head = alone ? (oldHeader ?? newHeader)!.cells.map((text): TableCell => ({ text, change: 'same' })) : cellsOf(oldNames, newNames);
    while (head.length < columns.length) head.push({ text: '', change: 'same' });
    const isHere = [oldHeader, newHeader].some((header) => header && (old.includes(header) || now.includes(header)));
    if (isHere) {
      if (alone || isMarked(head)) for (const header of [oldHeader, newHeader]) if (header) visible.add(header);
    } else {
      // The new names are a change of another block, here they only tell what the cells are.
      head = head.map((cell) => (cell.change === 'changed' ? { text: cell.text, change: 'same' } : cell));
    }
  }

  const missing = lines.filter((line) =>
    (line.kind === 'removed' && !visible.has(oldAt(line.oldNo)!)) || (line.kind === 'added' && !visible.has(newAt(line.newNo)!)));
  // Blank lines matter only when nothing else changed.
  const written = missing.filter((line) => line.text.trim() !== '');
  return { head, rows, hidden: visible.size > 0 ? written.length : missing.length };
}
