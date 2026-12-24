import MarkdownIt from 'markdown-it';
import type { DiffLine } from './types.ts';

/** Text with one look. `mark` tells that it differs from the other version. */
export interface TextPart {
  readonly text: string;
  /** Any of: strong, em, s, code, link, image, html. */
  readonly styles: readonly string[];
  /** Where a link or an image leads. */
  readonly href?: string;
  readonly mark?: boolean;
}

/** The smallest piece of a document that is shown as changed: a paragraph, an item of a list, a row of a table. */
export interface DocPart {
  readonly kind: 'heading' | 'text' | 'row' | 'code' | 'html' | 'rule';
  /** Of a heading. */
  readonly level: number;
  /** How many lists and quotes it is in. */
  readonly depth: number;
  readonly quote: number;
  /** The bullet, number or box of a list item. */
  readonly marker: string;
  /** One, except for the rows of a table. */
  readonly cells: readonly (readonly TextPart[])[];
  readonly align: readonly string[];
  /** The first one of a table or of a piece of code. */
  readonly first: boolean;
}

/** Lines counted from 1, the end is not included. */
interface PlacedPart extends DocPart { readonly start: number; readonly end: number }

export type Document = readonly PlacedPart[];

export interface ShownPart extends DocPart {
  readonly change: 'same' | 'added' | 'removed';
  /** Only the number of the item is another one. */
  readonly renumbered?: boolean;
}

export interface DocumentChange {
  readonly parts: readonly ShownPart[];
  /** Changed lines that make no difference in the formatted text. */
  readonly hidden: number;
}

export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdown|mkdn?)$/i.test(path);
}

// Raw HTML is recognized, to be shown as the text it is.
const parser = new MarkdownIt({ html: true });
// Every address is only shown, never opened, so the unusual ones must not be left out.
parser.validateLink = () => true;

type Token = ReturnType<typeof parser.parse>[number];

function textParts(tokens: readonly Token[]): TextPart[] {
  const parts: TextPart[] = [];
  const styles: string[] = [];
  let href: string | undefined;
  const add = (text: string, ...own: string[]) => {
    if (text !== '') parts.push({ text, styles: [...styles, ...own], ...(href !== undefined && { href }) });
  };
  for (const token of tokens) {
    const style = /^(strong|em|s|link)_(open|close)$/.exec(token.type);
    if (style?.[2] === 'open') {
      styles.push(style[1]!);
      if (style[1] === 'link') href = token.attrGet('href') ?? '';
    } else if (style) {
      styles.splice(styles.lastIndexOf(style[1]!), 1);
      if (style[1] === 'link') href = undefined;
    } else if (token.type === 'softbreak') add(' ');
    else if (token.type === 'hardbreak') add('\n');
    else if (token.type === 'code_inline') add(token.content, 'code');
    else if (token.type === 'html_inline') add(token.content, 'html');
    else if (token.type === 'image') {
      parts.push({ text: token.content || 'image', styles: [...styles, 'image'], href: token.attrGet('src') ?? '' });
    } else add(token.content);
  }
  // Pieces come apart where the lines of the source end, and nobody sees that.
  return parts.reduce<TextPart[]>((joined, part) => {
    const last = joined.at(-1);
    if (last && !part.styles.includes('image') && last.href === part.href && last.styles.join() === part.styles.join()) {
      joined[joined.length - 1] = { ...last, text: last.text + part.text };
    } else joined.push(part);
    return joined;
  }, []);
}

const plain = (text: string): TextPart[][] => [text === '' ? [] : [{ text, styles: [] }]];

/** Reads a document into a flat list, where every piece knows its lines. */
export function readMarkdown(source: string): Document {
  const parts: PlacedPart[] = [];
  const lists: { next: number | null }[] = [];
  let quote = 0;
  let item: { marker: string; line: number } | null = null;
  let row: { cells: TextPart[][]; align: string[]; start: number; end: number; first: boolean } | null = null;
  let head = false;

  const add = (kind: DocPart['kind'], start: number, end: number, cells: TextPart[][], more: Partial<DocPart> = {}) => {
    parts.push({
      kind, start: start + 1, end: end + 1, level: 0, depth: lists.length, quote,
      marker: item?.marker ?? '', cells, align: [], first: false, ...more,
    });
    item = null;
  };
  /** Code line by line, so that a change in it does not repeat all of it. */
  const addLines = (kind: 'code' | 'html', content: string, start: number, end: number, info: string | null) => {
    const lines = content === '' ? [] : content.replace(/\n$/, '').split('\n');
    let line = start;
    let first = true;
    const opening = info === '' && lines.length > 0;
    if (info !== null) {
      // Without a language there is nothing to say, unless there is nothing else either.
      if (info !== '' || lines.length === 0) {
        add(kind, line, lines.length === 0 ? end : line + 1, [[{ text: info || 'empty', styles: ['info'] }]], { first });
        first = false;
      }
      line++;
    }
    lines.forEach((text, index) => {
      // The lines around the code go with the first and the last one.
      add(kind, opening && index === 0 ? start : line + index, index === lines.length - 1 ? Math.max(end, line + index + 1) : line + index + 1, plain(text), { first });
      first = false;
    });
  };

  let text = source.replace(/^\ufeff/, '').replaceAll('\r\n', '\n').replaceAll('\r', ' ');
  const front = /^---[ \t]*\n(?:(?!---[ \t]*(?:\n|$)).*\n)*?---[ \t]*(?:\n|$)/.exec(text)?.[0];
  if (front) {
    const count = front.replace(/\n$/, '').split('\n').length;
    addLines('code', front.split('\n').slice(1, count - 1).join('\n'), 0, count, 'front matter');
    // Blank lines keep the numbers of the lines below.
    text = '\n'.repeat(count) + text.slice(front.length);
  }

  const tokens = parser.parse(text, {});
  tokens.forEach((token, index) => {
    const [start, end] = token.map ?? [0, 0];
    switch (token.type) {
      case 'bullet_list_open': lists.push({ next: null }); break;
      case 'ordered_list_open': lists.push({ next: Number(token.attrGet('start') ?? 1) }); break;
      case 'bullet_list_close':
      case 'ordered_list_close': lists.pop(); break;
      case 'blockquote_open': quote++; break;
      case 'blockquote_close': quote--; break;
      case 'list_item_open': {
        const list = lists.at(-1)!;
        item = { marker: list.next === null ? '•' : `${list.next++}.`, line: start };
        break;
      }
      case 'list_item_close':
        if (item) add('text', item.line, item.line + 1, [[]]);
        break;
      case 'thead_open': head = true; break;
      case 'tr_open':
        // The first row brings along the line that separates it from the others.
        row = { cells: [], align: [], start, end: head ? start + 2 : start + 1, first: head };
        head = false;
        break;
      case 'th_open':
      case 'td_open': row!.align.push(/text-align:(\w+)/.exec(token.attrGet('style') ?? '')?.[1] ?? ''); break;
      case 'tr_close':
        add('row', row!.start, row!.end, row!.cells, { align: row!.align, first: row!.first });
        row = null;
        break;
      case 'hr': add('rule', start, end, []); break;
      case 'fence': addLines('code', token.content, start, end, token.info.trim()); break;
      case 'code_block': addLines('code', token.content, start, end, null); break;
      case 'html_block': addLines('html', token.content, start, end, null); break;
      case 'inline': {
        const content = textParts(token.children ?? []);
        if (row) {
          row.cells.push(content);
          break;
        }
        const parent = tokens[index - 1]!;
        const [from, to] = parent.map ?? [start, end];
        const box = item && content[0] && /^\[([ xX])\] /.exec(content[0].text);
        if (box) {
          item = { ...item!, marker: box[1] === ' ' ? '☐' : '☑' };
          content[0] = { ...content[0]!, text: content[0]!.text.slice(4) };
        }
        const level = parent.type === 'heading_open' ? Number(parent.tag.slice(1)) : 0;
        add(level > 0 ? 'heading' : 'text', from, to, [content], { level });
        break;
      }
    }
  });
  return parts;
}

/** Steps that turn one list into the other: both, only the old or only the new item. */
function align<T>(a: readonly T[], b: readonly T[], keyOf: (item: T) => string): [T | null, T | null][] | null {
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

function lookOf({ kind, level, depth, quote, marker, cells, align: sides }: DocPart): string {
  // Numbers follow from the items above, so they are compared apart.
  return JSON.stringify([kind, level, depth, quote, /^\d/.test(marker) ? '1.' : marker, cells, sides]);
}

interface Word { readonly part: TextPart; readonly cell: number }

const wordKey = ({ part }: Word) => JSON.stringify([part.text, part.styles, part.href ?? null]);

function wordsOf({ cells }: DocPart): Word[] {
  return cells.flatMap((cell, index) => cell.flatMap((part) =>
    (part.text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? []).map((text) => ({ part: { ...part, text }, cell: index }))));
}

function cellsOf(words: readonly (Word & { mark: boolean })[], count: number): TextPart[][] {
  const cells: TextPart[][] = Array.from({ length: count }, () => []);
  for (const { part, cell, mark } of words) {
    const last = cells[cell]!.at(-1);
    if (last && (last.mark ?? false) === mark && last.href === part.href && last.styles.join() === part.styles.join()) {
      cells[cell]![cells[cell]!.length - 1] = { ...last, text: last.text + part.text };
    } else cells[cell]!.push({ ...part, ...(mark && { mark }) });
  }
  return cells;
}

/** Marks the words that differ; null when the two have too little in common to be versions of each other. */
function markWords<T extends DocPart>(before: T, after: T): [T, T] | null {
  if (before.kind !== after.kind) return null;
  const [a, b] = [wordsOf(before), wordsOf(after)];
  const steps = align(a, b, wordKey);
  if (!steps) return null;
  const length = (words: readonly Word[]) => words.reduce((sum, { part }) => sum + part.text.trim().length, 0);
  const common = length(steps.flatMap(([old, now]) => (old && now ? [old] : [])));
  // The same words with another look or address are still the same text.
  const sameText = a.map(({ part }) => part.text).join('') === b.map(({ part }) => part.text).join('');
  if (!sameText && common < 0.3 * Math.max(length(a), length(b))) return null;
  const side = (index: 0 | 1) => steps.flatMap((step) => {
    const word = step[index];
    return word ? [{ ...word, mark: !step[1 - index] }] : [];
  });
  return [{ ...before, cells: cellsOf(side(0), before.cells.length) }, { ...after, cells: cellsOf(side(1), after.cells.length) }];
}

/** Formatted text for some lines of a change, with what changed in it. */
export function documentChange(before: Document, after: Document, lines: readonly Pick<DiffLine, 'kind' | 'text' | 'oldNo' | 'newNo'>[]): DocumentChange {
  const finder = (document: Document) => {
    const places = new Map<number, PlacedPart>();
    for (const part of document) for (let line = part.start; line < part.end; line++) places.set(line, part);
    return (line: number | undefined) => (line === undefined ? undefined : places.get(line));
  };
  const [oldAt, newAt] = [finder(before), finder(after)];
  const old = [...new Set(lines.flatMap((line) => (line.kind === 'added' ? [] : oldAt(line.oldNo) ?? [])))];
  const now = [...new Set(lines.flatMap((line) => (line.kind === 'removed' ? [] : newAt(line.newNo) ?? [])))];
  const steps = align(old, now, lookOf) ?? [...old.map((part) => [part, null] as const), ...now.map((part) => [null, part] as const)];

  const parts: ShownPart[] = [];
  const visible = new Set<PlacedPart>();
  let removed: PlacedPart[] = [];
  let added: PlacedPart[] = [];
  const strip = ({ start: _start, end: _end, ...part }: PlacedPart): DocPart => part;
  const flush = () => {
    const pairs = new Map<PlacedPart, PlacedPart>();
    const marked = new Map<PlacedPart, PlacedPart>();
    let next = 0;
    for (const part of removed) {
      for (let index = next; index < added.length; index++) {
        const words = markWords(part, added[index]!);
        if (!words) continue;
        pairs.set(part, added[index]!);
        marked.set(part, words[0]);
        marked.set(added[index]!, words[1]);
        next = index + 1;
        break;
      }
    }
    // Each version of a piece comes right before its replacement.
    let shown = 0;
    const show = (part: PlacedPart, change: ShownPart['change']) => parts.push({ ...strip(marked.get(part) ?? part), change });
    for (const part of removed) {
      const pair = pairs.get(part);
      if (pair) while (added[shown] !== pair) show(added[shown++]!, 'added');
      show(part, 'removed');
      if (pair) show(added[shown++]!, 'added');
    }
    while (shown < added.length) show(added[shown++]!, 'added');
    for (const part of [...removed, ...added]) visible.add(part);
    [removed, added] = [[], []];
  };
  for (const [from, to] of steps) {
    if (from && to) {
      flush();
      const renumbered = from.marker !== to.marker;
      if (renumbered) visible.add(from).add(to);
      parts.push({ ...strip(to), change: 'same', ...(renumbered && { renumbered }) });
    } else if (from) removed.push(from);
    else added.push(to!);
  }
  flush();

  const missing = lines.filter((line) =>
    (line.kind === 'removed' && !visible.has(oldAt(line.oldNo)!)) || (line.kind === 'added' && !visible.has(newAt(line.newNo)!)));
  // Blank lines matter only when nothing else changed.
  const written = missing.filter((line) => line.text.trim() !== '');
  return { parts, hidden: visible.size > 0 ? written.length : missing.length };
}
