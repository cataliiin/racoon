import { isCell } from '../formats/notebook.ts';
import type { Anchor, Thread } from '../types.ts';

/** What became of the code of a comment that has no block in the review. */
export interface Whereabouts {
  /** Said to the user, next to the comment. */
  readonly shown: string;
  /** Said to the agent, before the code that was commented on. */
  readonly told: string;
  /** Where the code is in the file now, from 1; null when there is no such line. */
  readonly line: number | null;
  /** The first line of the whole block, when it is the same as it was. */
  readonly start: number | null;
  /** There is something to open. */
  readonly present: boolean;
}

const nowhere = { line: null, start: null, present: false };

/** Not known yet, or not a matter of lines, as with images. */
export const NOT_IN_REVIEW: Whereabouts = {
  ...nowhere,
  present: true,
  shown: 'not in this review',
  told: 'This code has changed since, or is not among the changes I am looking at now.',
};

const MISSING: Whereabouts = {
  ...nowhere, shown: 'its file no longer exists', told: 'This file no longer exists at this path.',
};

const strip = (line: string) => line.replace(/\r$/, '');

/** The place of these lines closest to where they were, from 1. */
function closest(lines: readonly string[], wanted: readonly string[], near: number): number | null {
  let best: number | null = null;
  for (let at = 0; at + wanted.length <= lines.length; at++) {
    if (!wanted.every((line, offset) => lines[at + offset] === line)) continue;
    if (best === null || Math.abs(at + 1 - near) < Math.abs(best - near)) best = at + 1;
  }
  return best;
}

function find({ code, context = [0, 0], newStart }: Anchor, lines: readonly string[]): { start: number; line: number } | null {
  if (code.length === 0) return null;
  const [above, below] = context;
  const wanted = code.map(strip);
  const whole = closest(lines, wanted, newStart);
  if (whole !== null) return { start: whole, line: Math.min(whole + above, lines.length) };
  // The lines around may have changed; short ones, such as a bracket, would be found anywhere.
  const core = wanted.slice(above, wanted.length - below);
  if (core.length === wanted.length || core.join('').replace(/\s/g, '').length < 12) return null;
  const line = closest(lines, core, newStart + above);
  return line === null ? null : { start: Math.max(1, line - above), line };
}

/** @param content the file as it is now; null when it is gone */
export function whereabouts({ origin, track }: Pick<Thread, 'origin' | 'track'>, content: string | null): Whereabouts {
  const { code, context } = origin;
  const isDeletion = code.length === 0 || (context !== undefined && context[0] + context[1] >= code.length);
  const kept = (line: number | null, start: number | null): Whereabouts => {
    const at = line === null ? '' : `, line ${line}`;
    return {
      line,
      start,
      present: content !== null,
      shown: `${isDeletion ? 'still deleted' : 'still in the file'}${at}`,
      told: isDeletion
        ? `This deletion is not among the changes I am looking at now, but the code is still gone${line === null ? '' : `, from around line ${line}`}.`
        : `This code is not among the changes I am looking at now, but it is still in the file${line === null ? '' : `, at line ${line}`}.`,
    };
  };
  if (origin.kind === 'meta') return content === null ? MISSING : NOT_IN_REVIEW;
  if (content === null) return code.length === 0 ? kept(null, null) : MISSING;

  const lines = content.split('\n').map(strip);
  // The lines of a notebook are those of its JSON, which nobody sees.
  const cell = isCell(origin);
  if (code.length === 0 && !cell && origin.removed.length > 0) {
    const back = closest(lines, origin.removed.map(strip), origin.newStart);
    if (back === null) return kept(null, null);
    return { line: back, start: null, present: true, shown: `back in the file, line ${back}`, told: `The code whose deletion I commented on is in the file again, at line ${back}.` };
  }
  const same = find(origin, lines);
  if (same) return cell ? kept(null, null) : kept(same.line, same.start);
  const next = track.fingerprint === origin.fingerprint ? null : find(track, lines);
  if (next || isDeletion) {
    const line = cell || !next ? null : next.line;
    return {
      line,
      start: null,
      present: next !== null,
      shown: `changed since${line === null ? '' : `, now at line ${line}`}`,
      told: `This code has changed since I commented on it${line === null ? '' : `; the new version is at line ${line}`}.`,
    };
  }
  return { ...nowhere, shown: 'no longer in the file', told: 'This code is no longer in the file the way I saw it.' };
}
