/**
 * Finds declaration names by reading the text. It is a display aid: a wrong or
 * missing name never affects what counts as reviewed.
 */

interface Declaration {
  name: string;
  kind: 'function' | 'class' | 'type';
}

const CODE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|py|rs|go|java|kt|kts|swift|cs|c|cc|cpp|cxx|h|hh|hpp|php|rb|scala|dart|lua|zig)$/i;

const WORDS =
  'export|default|abstract|public|private|protected|internal|static|final|sealed|partial|open|data|async|extern|inline|override|virtual|suspend|unsafe|const|declare|pub(?:\\([^)]*\\))?';
const TYPE_LIKE = new RegExp(
  `^(?:(?:${WORDS})\\s+)*(class|interface|enum|struct|trait|impl|type|namespace|module|object|record|protocol|extension|mod|union)(?:<[^>]*>)?\\s+([\\w$]+)`,
);
const FUNCTION = new RegExp(
  `^(?:(?:${WORDS})\\s+)*(?:function\\s*\\*?|def|fn|func|fun)\\s*(?:(?<=func\\s*)\\([^)]*\\)\\s*)?\\s([\\w$.:]+[?!]?)\\s*[(<\\[]`,
);
const RUBY_DEF = /^def\s+([\w.]+[?!=]?)/;
const ARROW =
  /^(?:export\s+)?(?:default\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::.+?)?=\s*(?:async\s*)?(?:function\b|\(|<|[\w$]+\s*=>)/;
const METHOD = /^((?:[\w$<>[\],.?&*:@~]+\s+)*)\*?([\w$~#]+)\s*(?:<[^>()]*>)?\(/;
const MODIFIER = /\b(?:public|private|protected|internal|static|override|virtual)\b/;
const NOT_A_METHOD =
  /^(?:if|for|foreach|while|switch|catch|return|await|throw|new|else|do|try|with|yield|case|typeof|delete|using|lock|synchronized|when|match|elif|unless|assert|print|function|super|go|defer|import)\b/;
const TRIVIA = /^(?:\/\/|\/\*|\*|@|#(?!\s*(?:include|define|if|endif|pragma|else|ifdef|ifndef|import|region)\b))/;
const CLOSER = /^(?:[)\]}]|\{$)/;
const CONTINUATION = /^(?:else|catch|finally|except|elif)\b/;

const CONTAINERS = new Set([
  'class', 'struct', 'trait', 'impl', 'namespace', 'module', 'object', 'record', 'protocol',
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

function declaration(line: string): Declaration | null {
  const text = line.trim();
  const typeLike = TYPE_LIKE.exec(text);
  if (typeLike) {
    return { name: typeLike[2]!, kind: CONTAINERS.has(typeLike[1]!) ? 'class' : 'type' };
  }
  const named = FUNCTION.exec(text) ?? RUBY_DEF.exec(text);
  if (named) return { name: named[1]!, kind: 'function' };
  const arrow = ARROW.exec(text);
  if (arrow && (/=>|\bfunction\b/.test(text) || text.endsWith('('))) {
    return { name: arrow[1]!, kind: 'function' };
  }
  const method = METHOD.exec(text);
  if (method && !NOT_A_METHOD.test(text) && !text.includes('=>') && !/=.*\(/.test(method[0])) {
    const opensBody = text.endsWith('{') && balanced(text);
    const hasModifier = MODIFIER.test(method[1]!) && /[(),]$/.test(text);
    if (opensBody || hasModifier) return { name: method[2]!, kind: 'function' };
  }
  return null;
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

function display(declared: Declaration, container: string | null): string {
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

  let found = declaration(seed);
  // Closing and opening braces sit at the level of their header, so that level
  // still has to be searched.
  let limit = indentOf(seed) + (!found && CLOSER.test(seed.trim()) ? 1 : 0);
  for (let i = above.length - 1; i >= 0 && limit > 0; i--) {
    const line = above[i]!;
    const text = line.trim();
    if (text === '' || indentOf(line) >= limit) continue;
    const declared = declaration(line);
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
const LONG_CONTAINER = 60;

function split(
  lines: readonly string[],
  start: number,
  end: number,
  container: string | null,
): Segment[] {
  const base = Math.min(
    ...lines
      .slice(start, end)
      // The brace that closes the container sits outside its members.
      .filter((line) => line.trim() !== '' && !CLOSER.test(line.trim()))
      .map(indentOf),
  );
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
    const declared = declaration(line);
    const own = declared !== null && declared.kind !== 'type';
    const previous = segments.at(-1);
    if (!own && previous && !previous.own) continue;
    segments.push({
      start: first, end, own,
      label: own ? display(declared, container) : container,
    });
  }
  if (segments.length === 0) return [{ start, end, label: container }];

  segments[0]!.start = start;
  segments.forEach((segment, index) => {
    segment.end = segments[index + 1]?.start ?? end;
  });
  return segments.map(({ start: from, end: to, label }) => ({ start: from, end: to, label }));
}

/** Splits a new file into declarations. Every line belongs to exactly one segment. */
export function splitNewFile(path: string, lines: readonly string[]): Segment[] {
  const whole = [{ start: 0, end: lines.length, label: null }];
  if (!CODE.test(path) || lines.every((line) => line.trim() === '')) return whole;

  return split(lines, 0, lines.length, null).flatMap((segment) => {
    if (segment.end - segment.start <= LONG_CONTAINER) return [segment];
    const header = lines
      .slice(segment.start, segment.end)
      .findIndex((line) => declaration(line)?.kind === 'class');
    if (header < 0 || indentOf(lines[segment.start + header]!) > 0) return [segment];
    const bodyStart = segment.start + header + 1;
    const members = split(lines, bodyStart, segment.end, segment.label).filter(
      (member) => member.end > member.start,
    );
    if (members.length < 2) return [segment];
    // The header stays with the first member's leading lines.
    members[0]!.start = segment.start;
    return members;
  });
}
