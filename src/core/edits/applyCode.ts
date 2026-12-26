import type { OutsideChange } from './proposal.ts';
import { type Block, currentCode } from '../types.ts';

const BOM = '\u00ef\u00bb\u00bf';

/** The text of a line read as latin1, without its line ending. */
export function plainLine(line: string): string {
  return Buffer.from(line, 'latin1').toString('utf8').replace(/\r?\n?$/, '').replace(/^\ufeff/, '');
}

/**
 * Replaces lines inside a file and leaves every other byte untouched.
 * @param content the file as latin1, one character per byte
 * @param from the first line to replace, from 0
 * @param code null deletes the lines
 * @returns the new content, or null when the expected lines are not there
 */
function replaceLines(
  content: string,
  from: number,
  expected: readonly string[],
  code: string | null,
): string | null {
  // Pieces keep their line endings.
  const pieces = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const current = pieces.slice(from, from + expected.length);
  if (current.length !== expected.length) return null;

  if (current.some((piece, i) => plainLine(piece) !== expected[i]!.replace(/\r$/, '').replace(/^\ufeff/, ''))) return null;

  const sample = current.length > 0 ? current : pieces;
  const crlf = sample.filter((piece) => piece.endsWith('\r\n')).length;
  // An emptied file cannot tell; the code itself may.
  const eol = crlf * 2 > sample.length || (sample.length === 0 && code?.includes('\r\n')) ? '\r\n' : '\n';
  const atEnd = from + expected.length === pieces.length;
  const endsOpen = atEnd && pieces.length > 0 && !pieces.at(-1)!.endsWith('\n');

  let replacement = '';
  if (code !== null) {
    let text = code.replace(/\r\n?/g, '\n');
    if (from === 0 && current.length > 0 && content.startsWith(BOM)) text = `\ufeff${text.replace(/^\ufeff/, '')}`;
    replacement = Buffer.from(text.replaceAll('\n', eol), 'utf8').toString('latin1');
    if (!endsOpen) replacement += eol;
  }
  const before = pieces.slice(0, from).join('');
  const glue = replacement !== '' && before !== '' && !before.endsWith('\n') ? eol : '';
  return before + glue + replacement + pieces.slice(from + expected.length).join('');
}

/** Writes the user's version of a block, with the changes it needs elsewhere in the file. */
export function applyProposal(
  content: string,
  block: Block,
  code: string,
  outside: readonly OutsideChange[] = [],
): string | null {
  if (block.kind !== 'code' || block.newStart < 0) return null;
  const isAbove = ({ line }: OutsideChange) => line <= block.newStart;
  return replaceAll(content, [
    ...outside.filter(isAbove).map(changeToPart),
    {
      from: block.newCount === 0 ? block.newStart : block.newStart - 1,
      expected: currentCode(block),
      code: code === '' ? null : code,
    },
    ...outside.filter((change) => !isAbove(change)).map(changeToPart),
  ]);
}

interface Part { from: number; expected: readonly string[]; code: string | null }

function changeToPart({ line, removed, added }: OutsideChange): Part {
  return { from: line - 1, expected: removed, code: added.length > 0 ? added.join('\n') : null };
}

/** Applies changes to a file, in the order they have in it, or none when one of them does not fit. */
export function applyChanges(content: string, changes: readonly OutsideChange[]): string | null {
  return replaceAll(content, changes.map(changeToPart));
}

function replaceAll(content: string, parts: readonly Part[]): string | null {
  // From the end, so that earlier line numbers stay right. Of those at the same line, the last one goes first too.
  return parts.toReversed()
    .sort((a, b) => b.from - a.from)
    .reduce<string | null>(
      (text, part) => (text === null ? null : replaceLines(text, part.from, part.expected, part.code)),
      content,
    );
}
