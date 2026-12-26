/** A function or another block of a file, with lines counted from 1. */
export interface FilePart {
  readonly from: number;
  /** The last line that has something on it. */
  readonly to: number;
  /** The last line before the next part. */
  readonly end: number;
  readonly label: string;
}

/** One way to bring in more of the file. */
export interface Choice {
  readonly label: string;
  readonly lines: number;
  /** All the lines of a long part, when only some of them come at once. */
  readonly of?: number;
}

/** Lines to bring in when nothing in the code says where to stop. */
const FEW = 10;
/** More than this of one function would fill the screen. */
const MANY = 40;

/** What can be brought in next to the lines shown, the nearest first. */
export function extendChoices(
  parts: readonly FilePart[], { first, last, total }: { first: number; last: number; total: number },
): { above: Choice[]; below: Choice[] } {
  const partAt = (line: number) => parts.find(({ from, end }) => from <= line && line <= end);

  const before = partAt(first - 1);
  const isStarted = before !== undefined && first <= before.to;
  const after = partAt(last + 1);
  const isBlankTail = after !== undefined && last >= after.to;
  const next = isBlankTail ? partAt(after.end + 1) : after;
  const isOpen = next !== undefined && last >= next.from;
  return {
    above: choices(before && { label: isStarted ? `Start of ${before.label}` : before.label, name: before.label, lines: first - before.from },
      'Start of file', first - 1),
    below: choices(next && { label: isOpen ? `End of ${next.label}` : next.label, name: next.label, lines: next.to - last },
      'End of file', total - last),
  };
}

function choices(part: { label: string; name: string; lines: number } | undefined, edge: string, left: number): Choice[] {
  const result: Choice[] = [];
  if (left <= 0) return result;
  if (part && part.lines > MANY) result.push({ label: `Part of ${part.name}`, lines: MANY, of: part.lines });
  else if (part && part.lines < left) result.push({ label: part.label, lines: part.lines });
  if (left > FEW && result[0]?.lines !== FEW) result.push({ label: `${FEW} lines`, lines: FEW });
  result.push({ label: edge, lines: left });
  return result;
}
