import type { Kind } from './syntax.ts';

/**
 * Finds declaration names by reading the text, where there is no parser or the parser
 * cannot make sense of the file. It is a display aid: a wrong or missing name never
 * affects what counts as reviewed.
 */

interface Declaration {
  name: string;
  /** `suite` and `section` are known by a text, not by a name: a group of tests, a single test, a part of a Vue file. */
  kind: Kind;
}

const CODE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|py|rs|go|java|kt|kts|swift|cs|c|cc|cpp|cxx|h|hh|hpp|php|rb|scala|dart|lua|zig)$/i;

const WORDS =
  'export|default|abstract|public|private|protected|internal|static|final|sealed|partial|open|data|async|extern|inline|local|override|virtual|suspend|unsafe|const|declare|pub(?:\\([^)]*\\))?';
const TYPE_LIKE = new RegExp(
  `^(?:(?:${WORDS})\\s+)*(class|interface|enum|struct|trait|impl|type|namespace|module|object|record|protocol|extension|mod|union)(?:<[^>]*>)?\\s+([\\w$]+)`,
);
const FUNCTION = new RegExp(
  `^(?:(?:${WORDS})\\s+)*(?:function\\s*\\*?|def|fn|func|fun)\\s*(?:(?<=func\\s*)\\([^)]*\\)\\s*)?\\s([\\w$.:]+[?!]?)\\s*[(<\\[]`,
);
const RUBY_DEF = /^def\s+([\w.]+[?!=]?)/;
const ARROW =
  /^(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::.+?)?=\s*(?:async\s*)?(?:function\b|\(|<|[\w$]+\s*=>)/;
/** Such as `const Card = memo((props) => {`. Only for names of components: other calls just make a value. */
const WRAPPED = /^(?:export\s+)?const\s+([A-Z][\w$]*[a-z][\w$]*)\s*(?::.+?)?=\s*[\w$.]+(?:<.*>)?\((?:.*(?:=>|\bfunction\b.*\)))?\s*[{(]?$/;
const TEST = /^(describe|context|suite|it|test)(?:\.\w+(?:\([^)]*\))?)*\(\s*(['"`])(.+?)\2\s*,.*(?:[{(]|=>)$/;
const TAG = /^<(script|template|style)\b/;
const METHOD = /^((?:[\w$<>[\],.?&*:@~]+\s+)*)[*&]*((?:[\w$]+(?:<[^>()]*>)?::)*[\w$~#]+)\s*(?:<[^>()]*>)?\(/;
const MODIFIER = /\b(?:public|private|protected|internal|static|override|virtual)\b/;
const NOT_A_METHOD =
  /^(?:if|for|foreach|while|switch|catch|return|await|throw|new|else|do|try|with|yield|case|typeof|delete|using|lock|synchronized|when|match|elif|unless|assert|print|function|super|go|defer|import)\b/;
// Comments, and what is written on a line of its own above a declaration.
export const TRIVIA = /^(?:template\s*<.*>$|\[[\w.]+(?:\(.*\))?\]$|\/\/|\/\*|\*|@|#(?![\w$]+\s*[(<]|\s*(?:include|define|if|endif|pragma|else|ifdef|ifndef|import|region)\b))/;
export const CLOSER = /^(?:[)\]}]|\{$|<\/|end\b[\s;,)]*$)/;
const CONTINUATION = /^(?:else|catch|finally|except|elif|elsif|rescue|ensure)\b/;

const CONTAINERS = new Set([
  'class', 'struct', 'trait', 'impl', 'module', 'object', 'record', 'protocol',
  'extension', 'mod',
]);

function balanced(line: string): boolean {
  let depth = 0;
  for (const char of line) {
    if (char === '(') depth++;
    else if (char === ')') depth--;
  }
  return depth === 0;
}

/** @param next the line after it, where some styles put the brace */
function declaration(line: string, next = ''): Declaration | null {
  const text = line.trim();
  const test = TEST.exec(text);
  if (test) {
    const title = test[3]!.replaceAll('`', "'");
    const name = `${test[1]}('${title.length > 60 ? `${title.slice(0, 59)}…` : title}')`;
    return { name, kind: /^(?:it|test)$/.test(test[1]!) ? 'section' : 'suite' };
  }
  const tag = TAG.exec(line);
  if (tag) return { name: `<${tag[1]}>`, kind: 'section' };
  const typeLike = TYPE_LIKE.exec(text);
  if (typeLike) {
    // Without a body it is about the whole file.
    if (typeLike[1] === 'namespace') return text.endsWith(';') ? null : { name: typeLike[2]!, kind: 'namespace' };
    return { name: typeLike[2]!, kind: CONTAINERS.has(typeLike[1]!) ? 'class' : 'type' };
  }
  const named = FUNCTION.exec(text) ?? RUBY_DEF.exec(text);
  if (named) {
    // In Go a method says before its name which type it is for.
    const receiver = /^func\s*\(\s*(?:\w+\s+)?\*?\s*(\w+)/.exec(text)?.[1];
    return { name: receiver ? `${receiver}.${named[1]!}` : named[1]!, kind: 'function' };
  }
  const arrow = ARROW.exec(text);
  if (arrow && (/=>|\bfunction\b/.test(text) || text.endsWith('('))) {
    return { name: arrow[1]!, kind: 'function' };
  }
  const wrapped = WRAPPED.exec(text);
  if (wrapped) return { name: wrapped[1]!, kind: 'function' };
  const method = METHOD.exec(text);
  if (method && !NOT_A_METHOD.test(text) && !text.includes('=>') && !/=.*\(/.test(method[0])) {
    const opensBody = (text.endsWith('{') || (next.trim() === '{' && !text.endsWith(';'))) && balanced(text);
    const hasModifier = MODIFIER.test(method[1]!) && /[(),]$/.test(text);
    if (opensBody || hasModifier) return { name: method[2]!, kind: 'function' };
  }
  return null;
}

/** The function or class that a line starts, if it does. */
export function declaredIn(line: string): Declaration | null {
  return declaration(line);
}

function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width++;
    else if (char === '\t') width += 4;
    else break;
  }
  return width;
}

export function display(declared: Declaration, container: string | null): string {
  const name = declared.kind === 'function' ? `${declared.name}()` : declared.name;
  return container ? `${container}.${name}` : name;
}

/**
 * Names the declaration a change belongs to.
 * @param above file lines before the change, in order
 * @param changed the changed lines themselves, first one first
 */
export function enclosingLabel(
  path: string,
  above: readonly string[],
  changed: readonly string[],
): string | null {
  if (!CODE.test(path)) return null;
  const seed =
    changed.find((line) => line.trim() !== '' && !TRIVIA.test(line.trim())) ??
    changed.find((line) => line.trim() !== '');
  if (seed === undefined) return null;

  let found = declaration(seed, changed[changed.indexOf(seed) + 1]);
  // Closing and opening braces sit at the level of their header, so that level
  // still has to be searched.
  let limit = indentOf(seed) + (!found && CLOSER.test(seed.trim()) ? 1 : 0);
  for (let i = above.length - 1; i >= 0 && limit > 0; i--) {
    const line = above[i]!;
    const text = line.trim();
    if (text === '' || indentOf(line) >= limit) continue;
    const declared = declaration(line, above[i + 1] ?? changed[0]);
    if (declared) {
      if (!found) {
        found = declared;
        if (declared.kind !== 'function') break;
      } else if (declared.kind === 'class') {
        return display(found, declared.name);
      } else {
        break;
      }
    }
    limit = indentOf(line) + (!declared && CLOSER.test(text) ? 1 : 0);
  }
  return found && display(found, null);
}

export interface Segment {
  /** Line range, end exclusive. */
  start: number;
  end: number;
  label: string | null;
}

/** Containers up to this many lines are read as a single block. */
export const LONG_CONTAINER = 60;

/** How the parts of a container are called: by its name when they have none, and before their own name. */
interface Container { rest: string | null; prefix: string | null }

function baseOf(lines: readonly string[]): number {
  // The brace that closes the container sits outside its members.
  return Math.min(...lines.filter((line) => line.trim() !== '' && !CLOSER.test(line.trim())).map(indentOf));
}

function split(lines: readonly string[], start: number, end: number, { rest, prefix }: Container): Segment[] {
  const base = baseOf(lines.slice(start, end));
  const segments: (Segment & { own: boolean })[] = [];
  let trivia: number | null = null;

  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    const text = line.trim();
    if (text === '' || indentOf(line) !== base) continue;
    if (CLOSER.test(text) || CONTINUATION.test(text)) continue;
    if (TRIVIA.test(text)) {
      trivia ??= i;
      continue;
    }
    const first = trivia ?? i;
    trivia = null;
    const declared = declaration(line, lines[i + 1]);
    const own = declared !== null && declared.kind !== 'type';
    const previous = segments.at(-1);
    if (!own && previous && (!previous.own || previous.label?.startsWith('<'))) continue;
    segments.push({
      start: first, end, own,
      label: own ? display(declared, declared.kind === 'suite' || declared.kind === 'section' ? null : prefix) : rest,
    });
  }
  if (segments.length === 0) return [{ start, end, label: rest }];

  segments[0]!.start = start;
  segments.forEach((segment, index) => {
    segment.end = segments[index + 1]?.start ?? end;
  });
  return segments.map(({ start: from, end: to, label }) => ({ start: from, end: to, label }));
}

/** Takes a long container apart, and what is long inside it. A namespace is only a wrapper, whatever its length. */
function refine(lines: readonly string[], segment: Segment): Segment[] {
  const inside = lines.slice(segment.start, segment.end);
  const base = baseOf(inside);
  const at = inside.findIndex((line) => line.trim() !== '' && indentOf(line) === base && !TRIVIA.test(line.trim()) && !CLOSER.test(line.trim()));
  const header = at < 0 ? null : declaration(inside[at]!, inside[at + 1]);
  if (!header || !['class', 'namespace', 'suite'].includes(header.kind)) return [segment];
  if (inside.length <= LONG_CONTAINER && header.kind !== 'namespace') return [segment];
  const members = split(lines, segment.start + at + 1, segment.end, {
    rest: header.kind === 'namespace' ? null : segment.label,
    prefix: header.kind === 'class' ? header.name : null,
  });
  if (members.length < 2 && header.kind !== 'namespace') return [segment];
  const parts = members.flatMap((member) => refine(lines, member));
  // The header stays with the first member's leading lines.
  parts[0]!.start = segment.start;
  return parts;
}

const MARKDOWN = /\.(?:md|mdx|markdown)$/i;

/** One section for each heading of the first two levels; long ones are split at the next levels too. */
function splitMarkdown(lines: readonly string[]): Segment[] {
  const headings: { line: number; level: number; label: string | null }[] = [];
  let fence: string | null = null;
  // Settings at the start of a page may have comments that look like headings.
  const closing = lines[0]?.trim() === '---' ? lines.findIndex((line, index) => index > 0 && line.trim() === '---') : -1;
  for (let line = closing + 1; line < lines.length; line++) {
    const text = lines[line]!;
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text.trimEnd());
    if (fence !== null) {
      if (mark && mark[1]!.startsWith(fence) && mark[2]!.trim() === '') fence = null;
      continue;
    }
    if (mark) {
      fence = mark[1]!;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(text);
    if (!heading) continue;
    const label = heading[2]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]|<[^>]*>/g, '').trim();
    headings.push({ line, level: heading[1]!.length, label: label || null });
  }
  const cut = (start: number, end: number, own: string | null, level: number): Segment[] => {
    const inside = headings.filter((heading) => heading.line > start && heading.line < end);
    const starts = inside.filter((heading) => heading.level <= level);
    if (level > 6 || inside.length === 0) return [{ start, end, label: own }];
    return [{ line: start, label: own }, ...starts].flatMap(({ line, label }, index) => {
      const until = starts[index]?.line ?? end;
      return until - line > LONG_CONTAINER ? cut(line, until, label, level + 1) : [{ start: line, end: until, label }];
    });
  };
  // What comes before the first heading belongs to it when it is only blank or settings.
  const first = headings[0];
  const isFirst = first !== undefined && lines.slice(closing + 1, first.line).every((line) => line.trim() === '');
  return cut(0, lines.length, isFirst ? first.label : null, 2)
    .filter((segment, index, all) => !(isFirst && index === 0 && all.length > 1 && segment.end === first.line))
    .map((segment, index) => (index === 0 ? { ...segment, start: 0 } : segment));
}

/** Splits a file into declarations, or into chapters. Every line belongs to exactly one segment. */
export function splitByText(path: string, lines: readonly string[]): Segment[] {
  const whole = [{ start: 0, end: lines.length, label: null }];
  if (lines.every((line) => line.trim() === '')) return whole;
  if (MARKDOWN.test(path)) return splitMarkdown(lines);
  if (!CODE.test(path)) return whole;
  return split(lines, 0, lines.length, { rest: null, prefix: null }).flatMap((segment) => refine(lines, segment));
}
