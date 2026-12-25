import type { LineView } from './protocol.ts';

/** The ways the panel can show the code of a block, in the order of the selector. */
export const CODE_VIEWS = ['changes', 'sideBySide', 'new', 'old'] as const;

export type CodeView = (typeof CODE_VIEWS)[number];

/** The views to review in. The old code alone is only a look back: decisions are about the code of now, so it is not remembered. */
export const REVIEW_VIEWS = ['changes', 'sideBySide', 'new'] as const satisfies readonly CodeView[];

export type ReviewView = (typeof REVIEW_VIEWS)[number];

export function isReviewView(value: unknown): value is ReviewView {
  return REVIEW_VIEWS.some((view) => view === value);
}

type Side = 'new' | 'old';

/** Unchanged lines one by one, and changed ones together with what they replace. */
function groups(lines: readonly LineView[]): LineView[][] {
  const result: LineView[][] = [];
  const changed = (line: LineView | undefined) => line?.kind === 'added' || line?.kind === 'removed';
  lines.forEach((line, index) => {
    if (changed(line) && changed(lines[index - 1])) result.at(-1)!.push(line);
    else result.push([line]);
  });
  return result;
}

/**
 * The code before or after the change. Lines that exist only in the other version
 * leave a mark behind: a block must not be Ok without knowing about them.
 */
export function oneSide(lines: readonly LineView[], side: Side): LineView[] {
  const hidden = side === 'new' ? 'removed' : 'added';
  return groups(lines).flatMap((group) => {
    const shown = group.filter((line) => line.kind !== hidden);
    if (shown.length > 0) return shown;
    const count = `${group.length} ${group.length === 1 ? 'line' : 'lines'}`;
    const text = side === 'new' ? `${count} deleted here` : `${count} added here`;
    return [{ kind: 'gap' as const, oldNo: null, newNo: null, spans: [[text, '', false] as const] }];
  });
}

/** Both versions, line next to line; null keeps the place of a line the other one has. */
export function sideBySide(lines: readonly LineView[]): { old: LineView | null; new: LineView | null }[] {
  return groups(lines).flatMap((group) => {
    if (group[0]!.kind === 'context' || group[0]!.kind === 'gap') return [{ old: group[0]!, new: group[0]! }];
    const old = group.filter((line) => line.kind === 'removed');
    const added = group.filter((line) => line.kind === 'added');
    return Array.from({ length: Math.max(old.length, added.length) }, (_, index) =>
      ({ old: old[index] ?? null, new: added[index] ?? null }));
  });
}
