import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileParts } from '../../core/diff/splitFile.ts';
import { highlightLines } from '../../core/formats/highlight.ts';
import { type Block, currentCode } from '../../core/types.ts';
import type { ReviewSession } from '../session.ts';
import type { Around } from '../../shared/protocol.ts';

async function fileLines(session: ReviewSession, block: Block): Promise<string[]> {
  const text = await readFile(path.join(session.repository.root, block.path), 'utf8').catch(() => '');
  return text.replace(/^\ufeff/, '').replaceAll('\r', '').split('\n');
}

/** The first line of the block in the file, from 0. */
function startOf(block: Block): number {
  return block.newCount === 0 ? block.newStart : block.newStart - 1;
}

/** Lines right above and below a block. Null when the block is no longer there. */
export async function linesAround(session: ReviewSession, block: Block, above: number, below: number): Promise<Around | null> {
  const lines = await fileLines(session, block);
  if (lines.at(-1) === '') lines.pop();
  const start = startOf(block);
  const end = start + block.newCount;
  const code = currentCode(block).map((line) => line.replace(/^\ufeff/, '').replace(/\r$/, ''));
  if (lines.slice(start, end).join('\n') !== code.join('\n')) return null;
  return {
    above: lines.slice(Math.max(0, start - above), start), below: lines.slice(end, end + below),
    first: start + 1, total: lines.length, parts: fileParts(block.path, lines), version: block.newBlob,
  };
}

/** Colors for code that is still being written, seen in its place in the file, maybe with lines around it. */
export async function colorsOf(
  session: ReviewSession, block: Block, code: string, above = 0, below = 0,
): Promise<[string, string][][]> {
  const lines = await fileLines(session, block);
  const start = Math.max(0, startOf(block) - above);
  const written = code.split('\n');
  lines.splice(start, above + block.newCount + below, ...written);
  const tokens = highlightLines(block.path, lines.join('\n'))?.slice(start, start + written.length) ?? [];
  return tokens.map((line) => line.map(([part, style]) => [part, style]));
}
