import { CLOSER, declaredIn, display, enclosingLabel, LONG_CONTAINER, type Segment, splitByText, TRIVIA } from './symbols.ts';
import { type Declaration, type Outline, outlineOf } from './syntax.ts';
import type { FilePart } from '../edits/extend.ts';
import type { DiffLine } from '../types.ts';

/** How the parts of a container are called: by its name when they have none, and before their own name. */
interface Container { readonly rest: string | null; readonly prefix: string | null }

type Part = Segment & { declaration: Declaration | null };

function split(
  lines: readonly string[], outline: Outline, declarations: readonly Declaration[], start: number, end: number, { rest, prefix }: Container,
): Part[] {
  const parts: Part[] = [];
  const isBlank = (row: number) => lines[row]!.trim() === '';
  let next = start;
  /** What is between two declarations; braces and last comments stay with what they follow. */
  const between = (until: number) => {
    const rows = Array.from({ length: until - next }, (_, index) => next + index);
    const isRest = rows.some((row) => !isBlank(row) && !outline.trivia.has(row) && !CLOSER.test(lines[row]!.trim()));
    if (isRest) parts.push({ start: next, end: until, label: rest, declaration: null });
  };
  for (const declaration of declarations) {
    // It starts on the line where the one before it ends.
    if (declaration.start < next) {
      next = Math.max(next, Math.min(declaration.end + 1, end));
      continue;
    }
    let from = declaration.start;
    for (let row = from - 1; row >= next && (isBlank(row) || outline.trivia.has(row)); row--) if (!isBlank(row)) from = row;
    between(from);
    const { name, kind } = declaration;
    parts.push({
      start: from, end, declaration,
      label: display({ name, kind }, kind === 'suite' || kind === 'section' ? null : prefix),
    });
    next = Math.min(declaration.end + 1, end);
  }
  if (parts.length === 0) return [{ start, end, label: rest, declaration: null }];
  between(end);
  parts[0]!.start = start;
  parts.forEach((part, index) => {
    part.end = parts[index + 1]?.start ?? end;
  });
  return parts;
}

/** What gets a section of its own. Types are read together with the code around them. */
function sectionsIn(declarations: readonly Declaration[]): Declaration[] {
  return declarations.filter(({ direct, kind }) => direct && kind !== 'type');
}

/** Takes a long container apart, and what is long inside it. A namespace is only a wrapper, whatever its length. */
function refine(lines: readonly string[], outline: Outline, part: Part): Segment[] {
  const { start, end, label, declaration } = part;
  const whole = [{ start, end, label }];
  if (!declaration || !['class', 'namespace', 'suite'].includes(declaration.kind)) return whole;
  const isNamespace = declaration.kind === 'namespace';
  const first = declaration.start + 1;
  if (first >= end || (end - start <= LONG_CONTAINER && !isNamespace)) return whole;
  const members = split(lines, outline, sectionsIn(declaration.children), first, end, {
    rest: isNamespace ? null : label, prefix: declaration.kind === 'class' ? declaration.name : null,
  });
  if (members.length < 2 && !isNamespace) return whole;
  const parts = members.flatMap((member) => refine(lines, outline, member));
  // The header stays with the first member's leading lines.
  parts[0]!.start = start;
  return parts;
}

/** Splits a file into declarations, or into chapters. Every line belongs to exactly one segment. */
export function splitFile(path: string, lines: readonly string[]): Segment[] {
  const outline = lines.every((line) => line.trim() === '') ? null : outlineOf(path, lines);
  if (!outline) return splitByText(path, lines);
  return split(lines, outline, sectionsIn(outline.declarations), 0, lines.length, { rest: null, prefix: null })
    .flatMap((part) => refine(lines, outline, part));
}

/** The same, for what can be brought in around a block. */
export function fileParts(path: string, lines: readonly string[]): FilePart[] {
  const segments = splitFile(path, lines);
  // A file that has no parts is only the file.
  if (segments.length < 2) return [];
  return segments.map(({ start, end, label }) => {
    let last = end;
    while (last > start + 1 && lines[last - 1]!.trim() === '') last--;
    const place = last === start + 1 ? `Line ${last}` : `Lines ${start + 1}-${last}`;
    return { from: start + 1, to: last, end, label: label ?? place };
  });
}

/** The declarations that have all these rows, from the outside in. */
function around(declarations: readonly Declaration[], first: number, last: number): Declaration[] {
  const found = declarations.find(({ start, end }) => start <= first && last <= end);
  return found ? [found, ...around(found.children, first, last)] : [];
}

/** Read as one: what is inside is not named on its own. */
function isUnit({ kind, start, end }: Declaration): boolean {
  return isFunction({ kind }) && end - start < LONGEST_FUNCTION;
}

function nameOf(declaration: Declaration | undefined): string | null {
  if (!declaration) return null;
  const { parent } = declaration;
  return display(declaration, parent?.kind === 'class' || parent?.kind === 'type' ? parent.name : null);
}

/** Fewer lines than this inside another function are only a helper. */
const HELPER = 3;

/** What is long enough to be named, or read, for itself. */
const withoutHelpers = (chain: readonly Declaration[]) =>
  chain.filter(({ start, end, parent }) => parent?.kind !== 'function' || end - start + 1 >= HELPER);

/** @param isNew for what was written as a whole, and so has one name */
function nameAround(chain: readonly Declaration[], isNew: (declaration: Declaration) => boolean = () => false): string | null {
  const named = withoutHelpers(chain);
  return nameOf(named.find((declaration) => isUnit(declaration) || isNew(declaration)) ?? named.at(-1));
}

const indentOf = (text: string) => text.search(/\S/);
export const isOnlyCloser = (text: string) => /^(?:[\s)\]};,]*|\s*end)$/.test(text);

/** A function with up to this many lines is reviewed as a whole when something in it changes. */
export const LONGEST_FUNCTION = 64;

/** Rows of a file; the last one is not included. */
export interface Rows { readonly start: number; readonly end: number }

const isFunction = ({ kind }: Pick<Declaration, 'kind'>) => kind === 'function' || kind === 'section';

/** Whether the function that has this row starts before it. */
export function isInsideFunction(outline: Outline, row: number): boolean {
  return around(outline.declarations, row, row).some((declaration) => isFunction(declaration) && declaration.start < row);
}

/** All functions, those inside others too. */
export function functionsOf({ declarations }: Pick<Outline, 'declarations'>): Rows[] {
  return declarations.flatMap((declaration) => [
    ...(isFunction(declaration) ? [{ start: declaration.start, end: declaration.end + 1 }] : []),
    ...functionsOf({ declarations: declaration.children }),
  ]);
}

/**
 * The rows of the short function around a row, with the comment above it.
 * @param fresh the rows of new code: a short class that is new as a whole is read like a function
 */
export function spanAround(outline: Outline, row: number, fresh?: Rows): Rows & { isNested: boolean } | null {
  let inside = row;
  while (outline.trivia.has(inside)) inside++;
  const chainAt = (at: number) => withoutHelpers(around(outline.declarations, at, at));
  const isNew = ({ kind, start, end }: Declaration) => (kind === 'class' || kind === 'suite') && fresh !== undefined && fresh.start <= start && end < fresh.end;
  const find = (at: number) => chainAt(at).find((declaration) => isUnit(declaration) || (isNew(declaration) && declaration.end - declaration.start < LONGEST_FUNCTION));
  // A comment at the end of a function is still inside it.
  const found = find(row) ?? find(inside);
  const length = found ? found.end - found.start + 1 : 0;
  // On one or two lines there is nothing more to read than around any other change.
  if (!found || length < HELPER || length > LONGEST_FUNCTION) return null;
  let { start } = found;
  while (found.start - start < LONGEST_FUNCTION && outline.trivia.has(start - 1)) start--;
  return row >= start ? { start, end: found.end + 1, isNested: isInsideFunction(outline, found.start) } : null;
}

/** The declarations that a run of removed lines had, as far as the text tells. */
function goneNames(removed: readonly DiffLine[], container: Declaration | undefined): string[] {
  const texts = removed.map(({ text }) => text).filter((text) => !TRIVIA.test(text.trim()) && !isOnlyCloser(text));
  return texts.filter((text) => indentOf(text) === indentOf(texts[0]!)).flatMap((text) => {
    const gone = declaredIn(text);
    return gone ? [display(gone, container?.kind === 'class' ? container.name : null)] : [];
  });
}

/** Names what a run of changed lines belongs to. `index` is where it starts. */
function runNames(outline: Outline, lines: readonly DiffLine[], index: number): (string | null)[] {
  const after = lines.slice(index);
  const length = after.findIndex(({ kind }) => kind === 'context');
  const run = length < 0 ? after : after.slice(0, length);
  const added = run.filter(({ kind }) => kind === 'added');
  // Rows are counted from 0, so this is the first one after what is still there above.
  const next = lines.slice(0, index).findLast(({ newNo }) => newNo !== undefined)?.newNo ?? (after.find(({ newNo }) => newNo !== undefined)?.newNo ?? 1) - 1;
  const place = around(outline.declarations, next - 1, next + added.length);
  const gone = place.some(isUnit) ? [] : goneNames(run.filter(({ kind }) => kind === 'removed'), place.at(-1));
  if (added.length === 0) return gone.length > 0 ? gone : [nameAround(place)];

  const isCode = ({ text, newNo }: DiffLine) => text.trim() !== '' && !outline.trivia.has(newNo! - 1);
  // A brace may come from the function above: Git cannot tell them apart.
  const code = added.filter((line) => isCode(line) && !isOnlyCloser(line.text));
  // What follows helps when only a comment above a declaration was changed.
  const current = after.filter(({ kind }) => kind !== 'removed');
  const seeds = code.length > 0 ? code : [current.find(isCode) ?? current[0]!];
  const [first, last] = [added[0]!.newNo! - 1, added.at(-1)!.newNo!];
  const names = seeds.map(({ newNo }) => {
    return nameAround(
      around(outline.declarations, newNo! - 1, newNo! - 1),
      ({ kind, start, end }) => kind !== 'namespace' && first <= start && end <= last,
    );
  });
  return names.some((name) => name !== null) ? names : gone;
}

/** A few names in full, and the number of the others. */
export function listNames(names: readonly (string | null)[]): string | null {
  if (names.length > 3) return `${names.slice(0, 2).map((name) => name ?? 'other code').join(', ')} and ${names.length - 2} more`;
  return names.filter((name) => name !== null).join(', ') || null;
}

/**
 * Names every declaration changed in a hunk; nearby ones can share it.
 * @param file the current lines of the file, when they are known
 */
export function hunkNamer(path: string, file: readonly string[] | null): (lines: readonly DiffLine[]) => string | null {
  const outline = file && outlineOf(path, file);
  return (lines) => {
    const starts = lines.flatMap(({ kind }, index) => (kind !== 'context' && (index === 0 || lines[index - 1]!.kind === 'context') ? [index] : []));
    const first = lines.find(({ newNo }) => newNo !== undefined)?.newNo;
    const above = !outline && file && first !== undefined ? file.slice(0, first - 1) : [];
    const names = starts.flatMap((index) => {
      if (outline) return runNames(outline, lines, index);
      const before = lines.slice(0, index).filter(({ kind }) => kind !== 'removed');
      return [enclosingLabel(path, [...above, ...before.map(({ text }) => text)], lines.slice(index).map(({ text }) => text))];
    });
    return listNames([...new Set(names.filter((name) => name !== null))]);
  };
}
