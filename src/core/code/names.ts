import type { DiffLine } from '../types.ts';
import { around, isOnlyCloser, isUnit, startWithComment, withoutHelpers } from './functions.ts';
import { declaredIn, display, enclosingLabel, TRIVIA } from './symbols.ts';
import { type Declaration, type Outline, outlineOf } from './syntax.ts';

function nameOf(declaration: Declaration | undefined): string | null {
  if (!declaration) return null;
  const { parent } = declaration;
  return display(declaration, parent?.kind === 'class' || parent?.kind === 'type' ? parent.name : null);
}

/**
 * What gives its name to a change.
 * @param isNew for what was written as a whole, and so has one name
 */
function namedAround(chain: readonly Declaration[], isNew: (declaration: Declaration) => boolean = () => false): Declaration | undefined {
  const named = withoutHelpers(chain);
  return named.find((declaration) => isUnit(declaration) || isNew(declaration)) ?? named.at(-1);
}

const indentOf = (text: string) => text.search(/\S/);

/** The outermost declarations that start between two rows; the last one is not included. */
function startingIn(declarations: readonly Declaration[], first: number, end: number): Declaration[] {
  return declarations.flatMap((declaration) =>
    (first <= declaration.start && declaration.start < end ? [declaration] : startingIn(declaration.children, first, end)));
}

/**
 * The declarations that a run of removed lines had.
 * @param before the old version of the file; without it, only the text tells
 */
function goneNames(removed: readonly DiffLine[], before: Outline | null, container: Declaration | undefined): string[] {
  const texts = removed.map(({ text }) => text).filter((text) => !TRIVIA.test(text.trim()) && !isOnlyCloser(text));
  if (texts.length === 0) return [];
  if (before) {
    const rows = new Map(removed.map(({ text, oldNo }) => [oldNo! - 1, text]));
    return startingIn(before.declarations, removed[0]!.oldNo! - 1, removed.at(-1)!.oldNo!)
      .filter(({ start }) => indentOf(rows.get(start) ?? '') === indentOf(texts[0]!)).flatMap((declaration) => nameOf(declaration) ?? []);
  }
  return texts.filter((text) => indentOf(text) === indentOf(texts[0]!)).flatMap((text) => {
    const gone = declaredIn(text);
    return gone ? [display(gone, container?.kind === 'class' ? container.name : null)] : [];
  });
}

const isOnlyComment = (lines: readonly DiffLine[]) => lines.every(({ text }) => text.trim() !== '' && TRIVIA.test(text.trim()));

/** What starts at a row, with its comment: a comment that was there was about it. */
function commentedAt({ declarations, trivia }: Outline, row: number): Declaration[] | null {
  let start = row;
  while (trivia.has(start)) start++;
  const chain = around(declarations, start, start);
  return chain.at(-1)?.start === start ? chain : null;
}

/** What a run of changed lines belongs to. */
interface RunPlace {
  /** One for each line that says something; undefined outside of any declaration. */
  readonly declarations: readonly (Declaration | undefined)[];
  /** The names of what is no longer in the file, when nothing else gives the run a name. */
  readonly gone: readonly string[];
  readonly run: readonly DiffLine[];
  /** The row right after it, if nothing was added. */
  readonly next: number;
}

/**
 * @param before the old version of the file, when it is known
 * @param index where the run starts
 * @param first the row in the file of the first of the lines
 */
function placeOfRun(outline: Outline, before: Outline | null, lines: readonly DiffLine[], index: number, first: number): RunPlace {
  const after = lines.slice(index);
  const length = after.findIndex(({ kind }) => kind === 'context');
  const run = length < 0 ? after : after.slice(0, length);
  const added = run.filter(({ kind }) => kind === 'added');
  const next = first + lines.slice(0, index).filter(({ kind }) => kind !== 'removed').length;
  const place = around(outline.declarations, next - 1, next + added.length);
  const gone = place.some(isUnit) ? [] : goneNames(run.filter(({ kind }) => kind === 'removed'), before, place.at(-1));
  if (added.length === 0) {
    if (gone.length > 0) return { declarations: [], gone, run, next };
    return { declarations: [namedAround(isOnlyComment(run) ? commentedAt(outline, next) ?? place : place)], gone, run, next };
  }

  // The blank lines left behind are not a part of the code below them.
  if (gone.length > 0 && added.every(({ text }) => text.trim() === '')) return { declarations: [], gone, run, next };

  const isCode = ({ text, newNo }: DiffLine) => text.trim() !== '' && !outline.trivia.has(newNo! - 1);
  // A brace may come from the function above: Git cannot tell them apart.
  const code = added.filter((line) => isCode(line) && !isOnlyCloser(line.text));
  // What follows helps when only a comment above a declaration was changed.
  const current = after.filter(({ kind }) => kind !== 'removed');
  const seeds = code.length > 0 ? code : [current.find(isCode) ?? current[0]!];
  const [from, to] = [added[0]!.newNo! - 1, added.at(-1)!.newNo!];
  const declarations = seeds.map(({ newNo }) => {
    return namedAround(
      around(outline.declarations, newNo! - 1, newNo! - 1),
      ({ kind, start, end }) => kind !== 'namespace' && from <= start && end <= to,
    );
  });
  return declarations.some((declaration) => declaration) ? { declarations, gone: [], run, next } : { declarations: [], gone, run, next };
}

/** Where each run of changed lines starts. */
function runStarts(lines: readonly DiffLine[]): number[] {
  return lines.flatMap(({ kind }, index) => (kind !== 'context' && (index === 0 || lines[index - 1]!.kind === 'context') ? [index] : []));
}

/** Whether the removed lines were whole declarations, and nothing else. */
function wereWhole(before: Outline, run: readonly DiffLine[]): boolean {
  const [first, end] = [run[0]!.oldNo! - 1, run.at(-1)!.oldNo!];
  const inside = (declarations: readonly Declaration[]): Declaration[] => declarations.flatMap((declaration) =>
    (first <= declaration.start && declaration.end < end ? [declaration] : inside(declaration.children)));
  const whole = inside(before.declarations);
  return whole.length > 0 && run.every(({ text, oldNo }) => {
    const row = oldNo! - 1;
    return text.trim() === '' || before.trivia.has(row) || whole.some(({ start, end: last }) => start <= row && row <= last);
  });
}

/** The rows of what the title of a block names. A side is missing where the title does not say how far it goes. */
interface Frame {
  /** With the comment above. */
  readonly start?: number;
  /** The first row after the comment. */
  readonly header?: number;
  /** The first row that is not included. */
  readonly end?: number;
  /** What was changed, each once. */
  readonly named: readonly Declaration[];
  /** All the changes are in the same declaration. */
  readonly isOne: boolean;
}

type Edges = Required<Pick<Frame, 'start' | 'header' | 'end'>>;

/**
 * How far the lines around some changes can go without showing code that the title does not name.
 * @param before the old version of the file
 * @param first the row in the file of the first of the lines
 */
export function frameOf(outline: Outline, before: Outline, lines: readonly DiffLine[], first: number): Frame {
  const named = new Set<Declaration>();
  const frames = runStarts(lines).flatMap((index): (Edges | null)[] => {
    const { declarations, gone, run, next } = placeOfRun(outline, before, lines, index, first);
    declarations.forEach((declaration) => declaration && named.add(declaration));
    if (declarations.length === 0) {
      // Only what was deleted as a whole has clear ends. Nothing around it belongs to it.
      const [removed, added] = [run.filter(({ kind }) => kind === 'removed'), run.filter(({ kind }) => kind === 'added')];
      const isWhole = gone.length > 0 && added.every(({ text }) => text.trim() === '') && wereWhole(before, removed);
      return [isWhole ? { start: next, header: next, end: next } : null];
    }
    return declarations.map((declaration) =>
      declaration ? { start: startWithComment(outline, declaration), header: declaration.start, end: declaration.end + 1 } : null);
  });
  const known = frames.filter((frame) => frame !== null);
  const top = known.reduce<Edges | null>((least, frame) => (least && least.start <= frame.start ? least : frame), null);
  return {
    ...(frames[0] && top && { start: top.start, header: top.header }),
    ...(frames.at(-1) && { end: Math.max(...known.map(({ end }) => end)) }),
    named: [...named], isOne: named.size === 1 && known.length === frames.length,
  };
}

/** A few names in full, and the number of the others. */
export function listNames(names: readonly (string | null)[]): string | null {
  if (names.length > 3) return `${names.slice(0, 2).map((name) => name ?? 'other code').join(', ')} and ${names.length - 2} more`;
  return names.filter((name) => name !== null).join(', ') || null;
}

/**
 * Names every declaration changed in a hunk; nearby ones can share it.
 * @param file the current lines of the file, when they are known
 * @param old its old lines, which tell the names of what is gone
 * @returns takes the lines of the hunk, and the row in the file of the first one
 */
export function hunkNamer(
  path: string, file: readonly string[] | null, old: readonly string[] | null = null,
): (lines: readonly DiffLine[], first: number) => string | null {
  const outline = file && outlineOf(path, file);
  const before = old && outlineOf(path, old);
  return (lines, first) => {
    const above = !outline && file ? file.slice(0, first) : [];
    const names = runStarts(lines).flatMap((index): readonly (string | null)[] => {
      if (outline) {
        const { declarations, gone } = placeOfRun(outline, before, lines, index, first);
        return declarations.length > 0 ? declarations.map(nameOf) : gone;
      }
      const shown = lines.slice(0, index).filter(({ kind }) => kind !== 'removed');
      return [enclosingLabel(path, [...above, ...shown.map(({ text }) => text)], lines.slice(index).map(({ text }) => text))];
    });
    return listNames([...new Set(names.filter((name) => name !== null))]);
  };
}
