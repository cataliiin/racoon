import { align } from './align.ts';
import { similarity } from './tracking.ts';
import type { Anchor, Block, DiffLine } from './types.ts';

type Json = Readonly<Record<string, unknown>>;

/** One line of a file, one character per byte. */
export interface FileLine { readonly raw: string; readonly noNewline: boolean }

/** A cell of a notebook, on lines of its own. */
export interface CellLines {
  readonly lines: readonly FileLine[];
  readonly cell: Json;
}

/** The lines of a notebook, in the order of the file: nothing is left out. */
export interface NotebookLines {
  readonly head: readonly FileLine[];
  readonly cells: readonly CellLines[];
  readonly tail: readonly FileLine[];
}

export function isNotebook(path: string): boolean {
  return /\.ipynb$/i.test(path);
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Texts are saved whole or as a list of lines. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) && value.every((part) => typeof part === 'string') ? value.join('') : value === undefined ? '' : JSON.stringify(value, null, 2);
}

/** Where the cells start and end in the text of a notebook that is known to be valid JSON. */
function cellSpans(text: string): [start: number, end: number][] {
  const spans: [number, number][] = [];
  let [depth, key, start, inside] = [0, '', 0, false];
  for (let at = 0; at < text.length; at++) {
    const letter = text[at];
    if (letter === '"') {
      let end = at + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (depth === 1 && /^\s*:/.test(text.slice(end + 1, end + 20))) key = text.slice(at + 1, end);
      at = end;
    } else if (letter === '{' || letter === '[') {
      depth++;
      if (letter === '[' && depth === 2 && key === 'cells') inside = true;
      if (inside && depth === 3) start = at;
    } else if (letter === '}' || letter === ']') {
      if (inside && depth === 3) spans.push([start, at]);
      if (--depth === 1) inside = false;
    }
  }
  return spans;
}

/** Null for anything that is not a notebook with each cell on its own lines. */
export function readNotebook(lines: readonly FileLine[]): NotebookLines | null {
  const text = lines.map(({ raw }) => raw).join('\n');
  let notebook: unknown;
  try {
    notebook = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(notebook) || !Array.isArray(notebook['cells'])) return null;
  const cells = notebook['cells'] as unknown[];
  const spans = cellSpans(text);
  if (spans.length !== cells.length || !cells.every((cell) => isObject(cell) && typeof cell['cell_type'] === 'string')) return null;
  const places: [first: number, last: number][] = [];
  let [line, at] = [0, 0];
  const lineAt = (offset: number) => {
    for (;;) {
      const end = text.indexOf('\n', at);
      if (end === -1 || end >= offset) return line;
      at = end + 1;
      line++;
    }
  };
  for (const [start, end] of spans) {
    const first = lineAt(start);
    if (text.slice(at, start).trim() !== '') return null;
    const last = lineAt(end);
    const rest = text.indexOf('\n', end);
    if (!/^\s*,?\s*$/.test(text.slice(end + 1, rest === -1 ? undefined : rest))) return null;
    places.push([first, last]);
  }
  if (places.length === 0) return { head: lines, cells: [], tail: [] };
  return {
    head: lines.slice(0, places[0]![0]),
    cells: places.map(([first, last], index) => ({ lines: lines.slice(first, places[index + 1]?.[0] ?? last + 1), cell: cells[index] as Json })),
    tail: lines.slice(places.at(-1)![1] + 1),
  };
}

export const sourceOf = (cell: Json) => textOf(cell['source']);

/** All that a cell says, apart from when it ran and how it was saved. */
function meaningOf(cell: Json): string {
  return JSON.stringify([cell['cell_type'], sourceOf(cell), outputsOf(cell).map(outputMeaning), settingsOf(cell)]);
}

function outputsOf(cell: Json): Json[] {
  return Array.isArray(cell['outputs']) ? cell['outputs'].map((output) => (isObject(output) ? output : { output_type: 'unknown', value: output })) : [];
}

function outputMeaning({ execution_count: _run, ...output }: Json): unknown {
  const data = isObject(output['data']) ? Object.entries(output['data']).map(([type, value]) => [type, textOf(value)]) : null;
  return { ...output, ...(output['text'] !== undefined && { text: textOf(output['text']) }), ...(data && { data }) };
}

/** What a cell has besides its source and its outputs. */
function settingsOf({ cell_type: _type, source: _source, outputs: _outputs, execution_count: _run, metadata, ...rest }: Json): string {
  const { execution: _times, ...kept } = isObject(metadata) ? metadata : {};
  return JSON.stringify({ ...rest, metadata: isObject(metadata) ? kept : metadata }, null, 2);
}

/** Whether there is more than the name that every cell has. */
function hasSettings(cell: Json): boolean {
  const { id: _id, metadata, ...rest } = JSON.parse(settingsOf(cell)) as Json;
  return Object.keys(rest).length > 0 || (isObject(metadata) && Object.keys(metadata).length > 0);
}

export type CellStep = readonly [old: number | null, now: number | null];

/** Pairs the cells of two versions, by their place in each. */
export function pairCells(before: readonly CellLines[], after: readonly CellLines[]): CellStep[] {
  const [old, now] = [before, after].map((cells) => cells.map(({ cell }, index) => (
    { index, id: cell['id'], type: cell['cell_type'], source: sourceOf(cell) }))) as [Numbered[], Numbered[]];
  const steps: CellStep[] = [];
  let [removed, added]: [Numbered[], Numbered[]] = [[], []];
  const flush = () => {
    let next = 0;
    const sameCount = removed.length === added.length;
    removed.forEach((from, place) => {
      const isVersion = (to: Numbered, index: number) => index >= next && ((from.id !== undefined && from.id === to.id) ||
        (from.type === to.type && similarity(from.source.split('\n'), to.source.split('\n')) >= 0.5));
      let found = added.findIndex(isVersion);
      // As many gone as new between the same cells: short ones may have nothing in common.
      if (found === -1 && sameCount && place >= next && added[place]!.type === from.type && !removed.some((other) => other !== from && other.id !== undefined && other.id === added[place]!.id)) found = place;
      if (found === -1) steps.push([from.index, null]);
      else {
        while (next < found) steps.push([null, added[next++]!.index]);
        steps.push([from.index, added[next++]!.index]);
      }
    });
    while (next < added.length) steps.push([null, added[next++]!.index]);
    [removed, added] = [[], []];
  };
  for (const [from, to] of align(old, now, ({ type, source }) => JSON.stringify([type, source])) ?? [...old.map((cell) => [cell, null] as const), ...now.map((cell) => [null, cell] as const)]) {
    if (from && to) {
      flush();
      steps.push([from.index, to.index]);
    } else if (from) removed.push(from);
    else added.push(to!);
  }
  flush();
  return steps;
}

interface Numbered { readonly index: number; readonly id: unknown; readonly type: unknown; readonly source: string }

const rawOf = (lines: readonly FileLine[]) => lines.map(({ raw }) => raw).join('\n').trimEnd();

/** A comma follows every cell but the last one. */
export const endsWithComma = (lines: readonly FileLine[]) => rawOf(lines).endsWith(',');

/** `again`: it only ran again, or was saved in another way. */
export function compareCells(old: CellLines, now: CellLines): 'same' | 'again' | 'changed' {
  const [before, after] = [old, now].map(({ lines }) => rawOf(lines).replace(/,$/, ''));
  if (before === after) return 'same';
  return meaningOf(old.cell) === meaningOf(now.cell) ? 'again' : 'changed';
}

/** The number in the label is the place of the cell in the notebook. */
export const cellLabel = (index: number, isDeleted: boolean) => `${isDeleted ? 'Deleted cell' : 'Cell'} ${index + 1}`;

export function isCell({ path, label, kind }: Pick<Block | Anchor, 'path' | 'label' | 'kind'>): boolean {
  return kind === 'code' && isNotebook(path) && /^(?:Cell|Deleted cell) \d+$/.test(label ?? '');
}

/** Reads a cell back from all its lines. */
export function parseCell(lines: readonly string[]): Json | null {
  try {
    const cell: unknown = JSON.parse(lines.join('\n').trimEnd().replace(/,$/, ''));
    return isObject(cell) ? cell : null;
  } catch {
    return null;
  }
}

/** The code or text of a cell, as it is typed in the notebook; null when these are not the lines of one. */
export function cellSource(lines: readonly string[]): string[] | null {
  const cell = lines.length > 0 ? parseCell(lines) : null;
  return cell && sourceOf(cell).split('\n');
}

export interface ShownOutput {
  readonly name: string;
  readonly text: string;
  /** For pictures, ready to be shown. */
  readonly image: string | null;
  readonly isCut: boolean;
}

export interface Versions<T> { readonly change: 'same' | 'added' | 'removed' | 'changed'; readonly old: T | null; readonly new: T | null }

export interface CellChange {
  readonly kind: string;
  /** The numbers it ran with. */
  readonly run: string;
  readonly lines: readonly DiffLine[];
  readonly outputs: (Versions<readonly ShownOutput[]> & {
    /** Kinds of content that changed but are not shown. */
    readonly unseen: readonly string[];
  }) | null;
  /** Only when they changed, or when a new or deleted cell has some. */
  readonly settings: Versions<string> | null;
}

const MAX_TEXT = 20_000;
const MAX_IMAGE = 5_000_000;
const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];
const TEXTS = ['text/plain', 'text/markdown', 'text/latex', 'application/json', 'text/html'];

/** Terminals color their text with marks that mean nothing here. */
// eslint-disable-next-line no-control-regex
const COLORS = /\u001b\[[0-9;]*[A-Za-z]/g;

function shownText(name: string, text: string): ShownOutput {
  const plain = text.replace(COLORS, '');
  return { name, text: plain.slice(0, MAX_TEXT), image: null, isCut: plain.length > MAX_TEXT };
}

function shownOutput(output: Json, unseen: (type: string, value: string) => void): ShownOutput {
  const data = output['data'];
  if (isObject(data)) {
    const parts = new Map(Object.entries(data).map(([type, value]) => [type, textOf(value)]));
    const picture = IMAGES.find((type) => {
      const value = parts.get(type);
      return value !== undefined && value.length <= MAX_IMAGE && (type === 'image/svg+xml' || /^[A-Za-z0-9+/=\s]+$/.test(value));
    });
    const main = picture ?? TEXTS.find((type) => parts.has(type));
    for (const [type, value] of parts) if (type !== main) unseen(type, value);
    if (isObject(output['metadata']) && Object.keys(output['metadata']).length > 0) unseen('settings of the output', JSON.stringify(output['metadata']));
    if (main === undefined) return { name: [...parts.keys()].join(', ') || 'Nothing', text: '', image: null, isCut: true };
    const value = parts.get(main)!;
    if (!picture) return shownText(main === 'text/plain' ? 'Result' : main, value);
    const content = picture === 'image/svg+xml' ? `,${encodeURIComponent(value.replace(/[\ud800-\udfff]/gu, '\ufffd'))}` : `;base64,${value.replace(/\s+/g, '')}`;
    return { name: 'Picture', text: '', image: `data:${picture}${content}`, isCut: false };
  }
  if (output['output_type'] === 'stream') return shownText(output['name'] === 'stderr' ? 'Errors (stderr)' : 'Printed', textOf(output['text']));
  if (output['output_type'] === 'error') {
    const trace = Array.isArray(output['traceback']) ? output['traceback'].map(textOf).join('\n') : '';
    const title = `${textOf(output['ename'])}: ${textOf(output['evalue'])}`;
    return shownText('Error', trace.replace(COLORS, '').includes(title) ? trace : `${title}\n${trace}`.trimEnd());
  }
  return shownText('Output', JSON.stringify(output, null, 2));
}

function versionsOf<T>(old: T | null, now: T | null, isSame: boolean): Versions<T> {
  return { change: old === null ? 'added' : now === null ? 'removed' : isSame ? 'same' : 'changed', old, new: now };
}

/** Lines that turn one text into the other, counted from 1. */
export function lineChanges(before: readonly string[], after: readonly string[]): DiffLine[] {
  const numbered = (lines: readonly string[]) => lines.map((text, index) => ({ text, no: index + 1 }));
  const [old, now] = [numbered(before), numbered(after)];
  const steps = align(old, now, ({ text }) => text) ?? [...old.map((line) => [line, null] as const), ...now.map((line) => [null, line] as const)];
  const lines: DiffLine[] = [];
  let added: DiffLine[] = [];
  for (const [from, to] of steps) {
    if (from && to) {
      lines.push(...added, { kind: 'context', text: to.text, oldNo: from.no, newNo: to.no });
      added = [];
    } else if (from) lines.push({ kind: 'removed', text: from.text, oldNo: from.no });
    else added.push({ kind: 'added', text: to!.text, newNo: to!.no });
  }
  return [...lines, ...added];
}

const KINDS: Record<string, string> = { code: 'Code', markdown: 'Markdown', raw: 'Raw text' };

/** A block with a cell, the way a notebook shows it; null when its lines are not those of a cell. */
export function cellChange(block: Pick<Block, 'lines' | 'path' | 'label' | 'kind'>): CellChange | null {
  if (!isCell(block)) return null;
  const side = (without: 'added' | 'removed') => {
    const lines = block.lines.filter(({ kind }) => kind !== without).map(({ text }) => text);
    return lines.length === 0 ? null : parseCell(lines) ?? undefined;
  };
  const [old, now] = [side('added'), side('removed')];
  if (old === undefined || now === undefined || (!old && !now)) return null;

  const kindOf = (cell: Json) => KINDS[textOf(cell['cell_type'])] ?? textOf(cell['cell_type']);
  const kinds = [...new Set([old, now].flatMap((cell) => (cell ? [kindOf(cell)] : [])))];
  const runs = [...new Set([old, now].flatMap((cell) => (typeof cell?.['execution_count'] === 'number' ? [`[${cell['execution_count']}]`] : [])))];
  const linesOf = (cell: Json | null) => (cell ? sourceOf(cell).split('\n') : []);

  const unseen = new Map<string, [old: string, now: string]>();
  const outputs = [old, now].map((cell, index) => cell && outputsOf(cell).map((output) => shownOutput(output, (type, value) => {
    const pair = unseen.get(type) ?? ['', ''];
    pair[index as 0 | 1] += `${value}\n`;
    unseen.set(type, pair);
  }))) as [ShownOutput[] | null, ShownOutput[] | null];
  const before = outputs[0]?.length ? outputs[0] : null;
  const after = outputs[1]?.length ? outputs[1] : null;
  const meanings = [old, now].map((cell) => JSON.stringify(cell ? outputsOf(cell).map(outputMeaning) : []));
  const settings = [old, now].map((cell) => cell && settingsOf(cell));
  return {
    kind: kinds.join(' → '),
    run: runs.length > 0 ? `In ${runs.join(' → ')}` : '',
    lines: lineChanges(linesOf(old), linesOf(now)),
    outputs: before || after ? {
      ...versionsOf(before, after, meanings[0] === meanings[1]),
      // Next to nothing, all of it is new or gone, and the names say what there was.
      unseen: before && after ? [...unseen].filter(([, [was, is]]) => was !== is).map(([type]) => type) : [...unseen.keys()],
    } : null,
    settings: old && now ? (settings[0] === settings[1] ? null : versionsOf(settings[0]!, settings[1]!, false))
      : hasSettings((old ?? now)!) ? versionsOf(settings[0]!, settings[1]!, false) : null,
  };
}

/** The end of a file name for the language of a notebook, as its code would be saved. */
export function notebookLanguage(text: string): string {
  const languages: Record<string, string> = {
    python: 'py', r: 'r', julia: 'jl', javascript: 'js', typescript: 'ts', scala: 'scala', ruby: 'rb', bash: 'sh', 'c#': 'cs', csharp: 'cs', 'c++': 'cpp', sql: 'sql', go: 'go', rust: 'rs', java: 'java', kotlin: 'kt',
  };
  try {
    const metadata = (JSON.parse(text) as Json)['metadata'] as Record<string, Record<string, unknown> | undefined> | undefined;
    const name = textOf(metadata?.['language_info']?.['name'] ?? metadata?.['kernelspec']?.['language'] ?? 'python').toLowerCase();
    return languages[name] ?? 'txt';
  } catch {
    return 'txt';
  }
}
