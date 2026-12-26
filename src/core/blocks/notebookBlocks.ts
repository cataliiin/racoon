import { bothVersions } from '../diff/hunks.ts';
import { partLines, type RawFile } from '../diff/parseDiff.ts';
import {
  cellLabel, type CellLines, compareCells, endsWithComma, type FileLine, type NotebookLines, pairCells, readNotebook,
} from '../formats/notebook.ts';
import type { Block } from '../types.ts';
import { BlockMaker, type Context, fingerprintOf, hash } from './makeBlock.ts';

const SETTINGS = 'Notebook settings';

/** Lines that every notebook has say nothing. */
const isEmptyFrame = (lines: readonly FileLine[]) => /^[\s{}[\],]*(?:"cells":)?[\s{}[\],]*$/.test(lines.map((line) => line.raw).join('\n'));

/**
 * One block for each cell, with all the lines of the cell, so that it can be read as one.
 * Null when the file is not a notebook that can be taken apart; it is then shown as text.
 */
export function notebookBlocks(raw: RawFile, context: Context, oldText: string | null): Block[] | null {
  if (raw.deleted || raw.hunks.length === 0 || (!raw.added && oldText === null)) return null;
  const versions = bothVersions(raw, oldText);
  const now = versions && readNotebook(versions.now);
  const old = raw.added ? { head: [], cells: [], tail: [] } satisfies NotebookLines : versions && readNotebook(versions.old);
  if (!old || !now) return null;

  const maker = new BlockMaker(context, raw.added);
  const blocks: Block[] = [];
  const again: { cell: number; lines: string }[] = [];
  let [oldLine, newLine] = [0, 0];
  const add = (label: string, before: readonly FileLine[], after: readonly FileLine[], isBound: boolean) => {
    const block = maker.make({
      oldStart: before.length > 0 ? oldLine + 1 : oldLine, oldCount: before.length,
      newStart: after.length > 0 ? newLine + 1 : newLine, newCount: after.length, lines: partLines(before, after),
    }, label);
    blocks.push({ ...block, ...(isBound && { isBound }) });
  };
  const frame = (before: readonly FileLine[], after: readonly FileLine[]) => {
    const isSame = before.length === after.length && before.every((line, index) => line.raw === after[index]!.raw && line.noNewline === after[index]!.noNewline);
    if (!isSame && !(before.length === 0 && isEmptyFrame(after))) add(SETTINGS, before, after, isFrameBound);
    oldLine += before.length;
    newLine += after.length;
  };

  // Without cells the list opens and closes on one line, with them it takes several.
  const isFrameBound = (old.cells.length === 0) !== (now.cells.length === 0);
  frame(old.head, now.head);
  const lastCell = now.head.length + now.cells.reduce((sum, { lines }) => sum + lines.length, 0);
  for (const [from, to] of pairCells(old.cells, now.cells)) {
    const before: CellLines | null = from === null ? null : old.cells[from]!;
    const after: CellLines | null = to === null ? null : now.cells[to]!;
    const difference = before && after ? compareCells(before, after) : 'changed';
    if (difference === 'again') again.push({ cell: to!, lines: fingerprintOf(partLines(before!.lines, after!.lines)) });
    else if (difference === 'changed') {
      const commas = [before, after].map((cell) => cell !== null && endsWithComma(cell.lines));
      const isBound = before && after ? commas[0] !== commas[1]
        // Without its comma it was the last one, and the cell before it would need another end.
        : after ? !commas[1] : !commas[0] || newLine >= lastCell;
      add(cellLabel((to ?? from)!, !after), before?.lines ?? [], after?.lines ?? [], isBound);
    }
    oldLine += before?.lines.length ?? 0;
    newLine += after?.lines.length ?? 0;
  }
  frame(old.tail, now.tail);
  if (again.length > 0) {
    const cells = again.map(({ cell }) => cell + 1);
    const note = `${cells.length === 1 ? 'Cell' : 'Cells'} ${cells.join(', ')}: the code and the output are the same. Only the run number, the run time or the way the file is saved is different.`;
    const fingerprint = hash('again', ...again.map(({ cell, lines }) => `${cell} ${lines}`));
    blocks.push({
      id: hash(context.path, 'again', fingerprint), path: context.path, kind: 'meta', change: 'modified', label: 'Only run again', note,
      oldStart: -1, oldCount: 0, newStart: -1, newCount: 0, lines: [], fingerprint, oldBlob: '', newBlob: '', inNewFile: false,
    });
  }
  return blocks.length > 0 ? blocks : null;
}
