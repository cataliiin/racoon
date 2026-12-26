import { listNames } from '../code/names.ts';
import { splitFile } from '../code/splitFile.ts';
import type { Segment } from '../code/symbols.ts';
import { alignAll } from '../diff/align.ts';
import { bothVersions } from '../diff/hunks.ts';
import { decodeBytes, partLines, type RawFile, type RawLine } from '../diff/parseDiff.ts';
import { similarity } from '../diff/similarity.ts';
import { isNotebook } from '../formats/notebook.ts';
import type { Block } from '../types.ts';
import { BlockMaker, type Context } from './makeBlock.ts';

/** From this share of changed lines on, in both versions, a file counts as rewritten. */
const REWRITTEN = 0.75;

/** Whether most of the old lines are gone and most of the current ones are new. Braces and blank lines say nothing. */
export function isRewritten(raw: RawFile, text: string | null): boolean {
  if (raw.added || raw.deleted || raw.binary || raw.hunks.length === 0 || text === null || isNotebook(raw.newPath)) return false;
  const count = (lines: readonly string[]) => lines.filter((line) => /[\p{L}\p{N}]/u.test(line)).length;
  const changed = (kind: RawLine['kind']) =>
    count(raw.hunks.flatMap(({ lines }) => lines.filter((line) => line.kind === kind).map((line) => decodeBytes(line.raw))));
  const [added, removed] = [changed('added'), changed('removed')];
  const now = count(text.split('\n'));
  const old = now - added + removed;
  return added > now * REWRITTEN && removed > old * REWRITTEN;
}

type SegmentStep = readonly [old: readonly Segment[], now: Segment | null];

/** Pairs the functions of two versions, by name and place, then by what is in them. */
function pairSegments(
  old: readonly Segment[], now: readonly Segment[], oldText: readonly string[], text: readonly string[],
): SegmentStep[] {
  const steps: SegmentStep[] = [];
  let [removed, added]: [Segment[], Segment[]] = [[], []];
  const flush = () => {
    let next = 0;
    let gone: Segment[] = [];
    // What was deleted in one place is read together.
    const drop = () => {
      if (gone.length > 0) steps.push([gone, null]);
      gone = [];
    };
    for (const from of removed) {
      const found = added.findIndex((to, index) => index >= next &&
        similarity(oldText.slice(from.start, from.end), text.slice(to.start, to.end)) >= 0.5);
      if (found === -1) {
        gone.push(from);
        continue;
      }
      drop();
      while (next < found) steps.push([[], added[next++]!]);
      steps.push([[from], added[next++]!]);
    }
    drop();
    while (next < added.length) steps.push([[], added[next++]!]);
    [removed, added] = [[], []];
  };
  for (const [from, to] of alignAll(old, now, ({ label }) => label ?? '')) {
    if (from && to) {
      flush();
      steps.push([[from], to]);
    } else if (from) removed.push(from);
    else added.push(to!);
  }
  flush();
  return steps;
}

/**
 * One block for each function of a rewritten file, next to what it was before. Together they
 * cover every change. Null when there is nothing to gain, or when the versions do not fit.
 */
export function rewrittenBlocks(raw: RawFile, context: Context, oldText: string | null): Block[] | null {
  const versions = oldText === null ? null : bothVersions(raw, oldText);
  if (!versions) return null;
  const { path } = context;
  const maker = new BlockMaker(context, false);
  const [before, after] = [versions.old, versions.now].map((lines) => lines.map((line) => decodeBytes(line.raw))) as [string[], string[]];
  const blocks: Block[] = [];
  let [oldLine, newLine] = [0, 0];
  for (const [from, to] of pairSegments(splitFile(path, before), splitFile(path, after), before, after)) {
    const [oldCount, newCount] = [from.reduce((sum, { start, end }) => sum + end - start, 0), to ? to.end - to.start : 0];
    const lines = partLines(versions.old.slice(oldLine, oldLine + oldCount), versions.now.slice(newLine, newLine + newCount));
    const place = {
      oldStart: oldCount > 0 ? oldLine + 1 : oldLine, oldCount,
      newStart: newCount > 0 ? newLine + 1 : newLine, newCount,
    };
    oldLine += oldCount;
    newLine += newCount;
    if (lines.every((line) => line.kind === 'context')) continue;
    blocks.push(maker.make({ ...place, lines }, to ? to.label : listNames(from.map(({ label }) => label))));
  }
  return blocks.length > 1 || raw.hunks.length > 1 ? blocks : null;
}
