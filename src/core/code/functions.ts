import type { Declaration, Outline } from './syntax.ts';

/** The declarations that have all these rows, from the outside in. */
export function around(declarations: readonly Declaration[], first: number, last: number): Declaration[] {
  const found = declarations.find(({ start, end }) => start <= first && last <= end);
  return found ? [found, ...around(found.children, first, last)] : [];
}

/** Read as one: what is inside is not named on its own. */
export function isUnit({ kind, start, end }: Declaration): boolean {
  return isFunction({ kind }) && end - start < LONGEST_FUNCTION;
}

/** Fewer lines than this inside another function are only a helper. */
export const HELPER = 3;

/** What is long enough to be named, or read, for itself. */
export const withoutHelpers = (chain: readonly Declaration[]) =>
  chain.filter(({ start, end, parent }) => parent?.kind !== 'function' || end - start + 1 >= HELPER);

export const isOnlyCloser = (text: string) => /^(?:[\s)\]};,]*|\s*end)$/.test(text);

/** A function with up to this many lines is reviewed as a whole when something in it changes. */
export const LONGEST_FUNCTION = 64;

/** Rows of a file; the last one is not included. */
export interface Rows { readonly start: number; readonly end: number }

export const isFunction = ({ kind }: Pick<Declaration, 'kind'>) => kind === 'function' || kind === 'part';

/** Whether the function that has this row starts before it. */
export function isInsideFunction(outline: Outline, row: number): boolean {
  return around(outline.declarations, row, row).some((declaration) => isFunction(declaration) && declaration.start < row);
}

/** Where a declaration starts, together with the comment right above it. */
export function startWithComment({ trivia }: Outline, { start }: Declaration): number {
  let first = start;
  while (start - first < LONGEST_FUNCTION && trivia.has(first - 1)) first--;
  return first;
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
  const start = startWithComment(outline, found);
  return row >= start ? { start, end: found.end + 1, isNested: isInsideFunction(outline, found.start) } : null;
}
