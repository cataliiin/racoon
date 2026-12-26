import { alignAll } from './align.ts';
import type { LineKind } from '../types.ts';

/**
 * Git output is parsed as latin1, one character per byte. Decoding it as UTF-8
 * first would turn different invalid bytes into the same replacement character,
 * and two different versions of a line could look identical.
 */
export function decodeBytes(raw: string): string {
  return Buffer.from(raw, 'latin1').toString('utf8');
}

export interface RawLine {
  kind: LineKind;
  raw: string;
  /** The file ends here without a newline. */
  noNewline: boolean;
}

/** What some lines of a file became. */
export function partLines(old: readonly Omit<RawLine, 'kind'>[], now: readonly Omit<RawLine, 'kind'>[]): RawLine[] {
  const steps = alignAll(old, now, ({ raw, noNewline }) => `${noNewline ? '\\' : ' '}${raw}`);
  return steps.map(([from, to]) => {
    const { raw, noNewline } = (to ?? from)!;
    return { kind: from && to ? 'context' : from ? 'removed' : 'added', raw, noNewline };
  });
}

export interface RawHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: RawLine[];
}

export interface RawFile {
  oldPath: string;
  newPath: string;
  added: boolean;
  deleted: boolean;
  renamed: boolean;
  binary: boolean;
  oldMode: string;
  newMode: string;
  oldBlob: string;
  newBlob: string;
  hunks: RawHunk[];
  /** Git could not open it, for example because another program keeps it for itself. */
  unreadable?: true;
}

const ESCAPES: Record<string, string> = {
  a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\',
};

/** Reads one path, quoted C-style by Git when it holds special characters. */
function readPath(text: string): string {
  // Git ends unquoted names that contain spaces with a tab.
  if (!text.startsWith('"')) return decodeBytes(text.replace(/\t$/, ''));
  const body = text.slice(1, text.lastIndexOf('"'));
  return decodeBytes(
    body.replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : (ESCAPES[code] ?? code),
    ),
  );
}

function stripPrefix(path: string): string {
  return path.replace(/^[ab]\//, '');
}

/** `diff --git a/x b/x`: both names are equal here, renames have their own lines. */
function pathFromHeader(line: string): string {
  const rest = line.slice('diff --git '.length);
  const half = rest.slice((rest.length + 1) / 2);
  return stripPrefix(readPath(half));
}

export function parseDiff(output: string): RawFile[] {
  const lines = output.split('\n');
  const files: RawFile[] = [];
  let file: RawFile | undefined;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i++]!;
    if (line.startsWith('diff --git ')) {
      const path = pathFromHeader(line);
      file = {
        oldPath: path, newPath: path, added: false, deleted: false, renamed: false,
        binary: false, oldMode: '', newMode: '', oldBlob: '', newBlob: '', hunks: [],
      };
      files.push(file);
      continue;
    }
    if (!file) continue;

    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const parsed: RawHunk = {
        oldStart: Number(hunk[1]), oldCount: Number(hunk[2] ?? 1),
        newStart: Number(hunk[3]), newCount: Number(hunk[4] ?? 1), lines: [],
      };
      let oldLeft = parsed.oldCount;
      let newLeft = parsed.newCount;
      // Counting, not pattern matching: code may itself look like a diff header.
      while (oldLeft > 0 || newLeft > 0) {
        const body = lines[i++];
        if (body === undefined) throw new Error('Truncated diff');
        if (body.startsWith('\\')) {
          parsed.lines.at(-1)!.noNewline = true;
          continue;
        }
        const kind = body[0] === '+' ? 'added' : body[0] === '-' ? 'removed' : 'context';
        if (kind !== 'added') oldLeft--;
        if (kind !== 'removed') newLeft--;
        parsed.lines.push({ kind, raw: body.slice(1), noNewline: false });
      }
      if (lines[i]?.startsWith('\\')) {
        parsed.lines.at(-1)!.noNewline = true;
        i++;
      }
      file.hunks.push(parsed);
      continue;
    }

    const [, key, value] =
      /^(old mode|new mode|new file mode|deleted file mode|rename from|rename to|index|---|\+\+\+) (.*)$/s.exec(
        line,
      ) ?? [];
    if (key === undefined || value === undefined) {
      if (line.startsWith('Binary files ')) file.binary = true;
      continue;
    }
    switch (key) {
      case 'old mode': file.oldMode = value; break;
      case 'new mode': file.newMode = value; break;
      case 'new file mode': file.added = true; file.newMode = value; break;
      case 'deleted file mode': file.deleted = true; file.oldMode = value; break;
      case 'rename from': file.renamed = true; file.oldPath = readPath(value); break;
      case 'rename to': file.renamed = true; file.newPath = readPath(value); break;
      case 'index': {
        const blobs = /^([0-9a-f]+)\.\.([0-9a-f]+)/.exec(value);
        file.oldBlob = blobs?.[1] ?? '';
        file.newBlob = blobs?.[2] ?? '';
        break;
      }
      case '---':
        if (value !== '/dev/null') file.oldPath = stripPrefix(readPath(value));
        break;
      case '+++':
        if (value !== '/dev/null') file.newPath = stripPrefix(readPath(value));
        break;
    }
  }
  return files;
}
