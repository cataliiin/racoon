import type { FilePart } from '../edits/extend.ts';
import { CLOSER, display, LONG_CONTAINER, type Segment, splitByText } from './symbols.ts';
import { type Declaration, type Outline, outlineOf } from './syntax.ts';

/** How the parts of a container are called: by its name when they have none, and before their own name. */
interface Container { readonly rest: string | null; readonly prefix: string | null }

/** In C, C++ and C#: an `#if` goes with what follows it, and an `#endif` with what is before it. */
const CONDITION = /^#\s*(?:if|ifdef|ifndef|elif|else)\b/;
const END_OF_CONDITION = /^#\s*endif\b/;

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
    const isRest = rows.some((row) => {
      const text = lines[row]!.trim();
      return text !== '' && !outline.trivia.has(row) && !CLOSER.test(text) && !END_OF_CONDITION.test(text);
    });
    if (isRest) parts.push({ start: next, end: until, label: rest, declaration: null });
  };
  for (const declaration of declarations) {
    // It starts on the line where the one before it ends.
    if (declaration.start < next) {
      next = Math.max(next, Math.min(declaration.end + 1, end));
      continue;
    }
    let from = declaration.start;
    for (let row = from - 1; row >= next && (isBlank(row) || outline.trivia.has(row) || CONDITION.test(lines[row]!.trim())); row--) if (!isBlank(row)) from = row;
    between(from);
    const { name, kind } = declaration;
    parts.push({
      start: from, end, declaration,
      label: display({ name, kind }, kind === 'suite' || kind === 'part' ? null : prefix),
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

/** What gets a block of its own. Types are read together with the code around them. */
function blocksIn(declarations: readonly Declaration[]): Declaration[] {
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
  const members = split(lines, outline, blocksIn(declaration.children), first, end, {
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
  return split(lines, outline, blocksIn(outline.declarations), 0, lines.length, { rest: null, prefix: null })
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
