import { cellSource, isCell } from '../formats/notebook.ts';
import { compareLines } from '../edits/proposal.ts';
import { type Anchor, type Block, type CommentedLines, contextOf, type DiffLine, type FileChange, type LineRange, type Snapshot, type Thread } from '../types.ts';
import { NOT_IN_REVIEW, type Whereabouts } from './whereabouts.ts';

export interface OutgoingComment {
  thread: Thread;
  /** Null when the comment is no longer tied to a block. */
  block: Block | null;
  /** The code in the file was written by the user, not by the agent. */
  own: boolean;
  /** The block as it is now, or as it was when last seen. */
  anchor: Anchor;
  /** What was asked about this code before, which is not repeated in the comment. */
  earlier?: readonly string[];
  /** What is known about its code, when there is no block. */
  where?: Whereabouts | null;
  /** The lines it is about, as they are now. Without a place, they are as they were: the code there is another. */
  lines?: { readonly place: LineRange | null; readonly code: CommentedLines['code'] } | null;
}

/** What the message says besides the comments. */
export interface MessageForm {
  /** Said once, about everything. */
  readonly note: string;
  /** Quote what changed in each block, not only its place. */
  readonly code: boolean;
  /** List the verified blocks as not to be modified. */
  readonly verified: boolean;
  /** Ask for a short reply to each comment. */
  readonly reply: boolean;
}

export const DEFAULT_FORM: MessageForm = { note: '', code: true, verified: true, reply: true };

export function lineRange(start: number, count: number): string {
  if (start < 0) return '';
  if (count <= 0) return `after line ${start}`;
  return count === 1 ? `line ${start}` : `lines ${start}-${start + count - 1}`;
}

/** Lines someone chose, not those of a block. */
export function chosenLines({ side, start, count }: LineRange): string {
  return `${side === 'old' ? 'deleted ' : ''}${lineRange(start, count)}`;
}

/** Where a block is in the file, from its first changed line to the last: the lines around them do not count. */
export function changedLines(place: Block | Anchor): string {
  const [above, below] = 'lines' in place ? contextOf(place) : place.context ?? [0, 0];
  const range = (start: number, count: number): [start: number, count: number] => {
    const left = Math.max(0, count - above - below);
    // With nothing of its own left, it comes after the line before.
    return [start + above - (left === 0 && count > 0 ? 1 : 0), left];
  };
  const [start, count] = range(place.newStart, place.newCount);
  // Deleted from the very start, maybe with the whole file: there is no line before.
  return start === 0 && count === 0 ? `${lineRange(...range(place.oldStart, place.oldCount))} of the old version` : lineRange(start, count);
}

/** `change`: what the user is reviewing, old code and new. */
type CodeRole = 'change' | 'current' | 'deleted' | 'proposed' | 'outside';

/** The message piece by piece: the text and the page that shows it come from the same place. */
export type MessagePart =
  /** How to read the comments; only for the agent. */
  | { readonly kind: 'intro'; readonly text: string }
  /** The number is for the agent's answer; `threadId` tells which draft this starts. */
  | { readonly kind: 'heading'; readonly number: number | null; readonly path: string | null; readonly title: string; readonly threadId: string | null }
  /** `proposal`: stands for the proposed code, when that is to delete everything. */
  | { readonly kind: 'text'; readonly text: string; readonly proposal?: true }
  | { readonly kind: 'comment'; readonly text: string }
  /** Earlier requests about the same code; whether they were met is for the comment to say. */
  | { readonly kind: 'earlier'; readonly items: readonly string[] }
  /** `diff`: each line of the code starts with a sign. */
  | { readonly kind: 'code'; readonly title: string; readonly code: string; readonly path: string; readonly role: CodeRole; readonly diff: boolean }
  | { readonly kind: 'list'; readonly items: readonly { readonly path: string; readonly detail: string }[] }
  | { readonly kind: 'closing'; readonly text: string };

/** A fence longer than any run of backticks inside, so code cannot close it. */
function fenced(code: string, language: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}

function markdown(part: MessagePart): string {
  switch (part.kind) {
    case 'heading': {
      const title = [part.path && `\`${part.path}\``, part.title].filter(Boolean).join(' · ');
      return `## ${part.number === null ? '' : `${part.number}. `}${title}`;
    }
    case 'intro':
    case 'text': return part.text;
    case 'comment': return `**Comment:** ${part.text}`;
    case 'earlier': return part.items.length === 1 ? `**I asked before:** ${part.items[0]}`
      : `**I asked before:**\n${part.items.map((text) => `- ${text.replaceAll('\n', '\n  ')}`).join('\n')}`;
    case 'code': {
      const language = part.diff ? 'diff' : (/\.ipynb$/i.test(part.path) ? '' : /\.(\w+)$/.exec(part.path)?.[1]?.toLowerCase() ?? '');
      return `**${part.title}:**\n${fenced(part.code, language)}`;
    }
    case 'list': return part.items.map(({ path, detail }) => `- \`${path}\`${detail}`).join('\n');
    case 'closing': return `---\n\n${part.text}`;
  }
}

const INTRO = 'These are my review comments on the current changes. Handle each one by its number. ' +
  'If a comment only asks a question, answer it without changing code. Line numbers are from before you start editing.';

/** Longer code is not quoted whole: the agent has the file. */
const LONG = 30;
/** Lines quoted from the start of long code. */
const START = 10;
/** Lines kept at each end of a long run that is left out of a diff. */
const EDGE = 4;

const SIGN: Record<DiffLine['kind'], string> = { context: ' ', added: '+', removed: '-' };

/** Of a long function, only what is around its changes. */
function shortened(lines: readonly DiffLine[]): { lines: readonly DiffLine[]; left: number }[] {
  const isNear = (index: number) => lines.slice(Math.max(0, index - EDGE), index + EDGE + 1).some(({ kind }) => kind !== 'context');
  const parts: { lines: DiffLine[]; left: number }[] = [{ lines: [], left: 0 }];
  lines.forEach((line, index) => {
    if (lines.length > LONG && !isNear(index)) {
      if (parts.at(-1)!.lines.length > 0) parts.push({ lines: [], left: 0 });
      parts.at(-1)!.left++;
    } else parts.at(-1)!.lines.push(line);
  });
  return parts;
}

/** The change in a whole function: what changed is always written, as are the lines next to it. */
function functionText(lines: readonly DiffLine[]): string {
  return shortened(lines).flatMap(({ lines: some, left }) => [
    ...(left > 0 ? [`@@ ${left} ${left === 1 ? 'line' : 'lines'} left out, see the file @@`] : []),
    ...some.map(({ kind, text }) => SIGN[kind] + text),
  ]).join('\n');
}

/** @param inFile the lines the agent can read for itself; all others are always written */
function diffText(lines: readonly DiffLine[], inFile: (line: DiffLine) => boolean): string {
  const result: string[] = [];
  const write = (some: readonly DiffLine[]) => result.push(...some.map(({ kind, text }) => SIGN[kind] + text));
  for (let start = 0; start < lines.length;) {
    let end = start + 1;
    while (end < lines.length && inFile(lines[end]!) === inFile(lines[start]!)) end++;
    const run = lines.slice(start, end);
    const left = run.length - 2 * EDGE;
    if (lines.length > LONG && inFile(run[0]!) && left > 1) {
      write(run.slice(0, EDGE));
      result.push(`@@ ${left} lines left out, see the file @@`);
      write(run.slice(-EDGE));
    } else write(run);
    start = end;
  }
  return result.join('\n');
}

/** Old code and new, or null when the block has only one of them. */
function changeOf(block: Block): readonly DiffLine[] | null {
  if (block.inNewFile || block.kind !== 'code') return null;
  if (!isCell(block)) return block.lines;
  const side = (other: DiffLine['kind']) => cellSource(block.lines.filter(({ kind }) => kind !== other).map(({ text }) => text));
  const [before, after] = block.change === 'modified' ? [side('added'), side('removed')] : [null, null];
  const lines = before && after && compareLines(before, after);
  // What changed may be the output, or the settings.
  return lines && lines.some(({ kind }) => kind !== 'context') ? lines : null;
}

/** The user's version as a diff, when most of the code stays: shorter, and it shows what is different. */
function proposedDiff(current: readonly string[], proposed: string): readonly DiffLine[] | null {
  const lines = compareLines(current.map((line) => line.replace(/\r$/, '')), proposed.replaceAll('\r', '').split('\n'));
  const same = lines.filter(({ kind }) => kind === 'context').length;
  return same >= lines.length - same ? lines : null;
}

/** Cells are quoted the way they are typed, not the way the file saves them. */
function readable(anchor: Anchor, thread: Thread): Anchor {
  if (!isCell(anchor) || thread.code !== undefined) return anchor;
  return { ...anchor, code: cellSource(anchor.code) ?? anchor.code, removed: cellSource(anchor.removed) ?? anchor.removed };
}

/** The lines of a list next to those chosen, in one piece. */
function near<T>(lines: readonly T[], isChosen: (line: T) => boolean): readonly T[] {
  const first = lines.findIndex(isChosen);
  return first === -1 ? [] : lines.slice(Math.max(0, first - EDGE), lines.findLastIndex(isChosen) + EDGE + 1);
}

/** The lines a comment is about, and then a little of what is around them. */
function linesText({ place, code }: NonNullable<OutgoingComment['lines']>, path: string, block: Block | null, quoted: boolean): MessagePart[] {
  const it = code.length === 1 ? 'line' : 'lines';
  const quote = (title: string, role: CodeRole, text: readonly string[], diff = false): MessagePart => ({ kind: 'code', title, code: text.join('\n'), path, role, diff });
  if (!place) return [quote(`The ${it} I commented on, which changed since`, 'deleted', code)];
  // What is not in the file, or not among the changes, is always written.
  if (!quoted && place.side === 'new' && block) return [];
  const about = quote(`The ${it} I commented on`, place.side === 'old' ? 'deleted' : 'current', code);
  if (!block || !quoted) return [about];
  const isChosen = (line: DiffLine) => {
    const at = place.side === 'old' ? line.kind === 'removed' && line.oldNo : line.newNo;
    return typeof at === 'number' && at >= place.start && at < place.start + place.count;
  };
  const change = changeOf(block);
  const around = near(change ?? block.lines.filter(({ kind }) => kind !== 'removed'), isChosen);
  if (around.length <= code.length) return [about];
  return [about, change ? quote('The change around it', 'change', around.map(({ kind, text }) => SIGN[kind] + text), true)
    : quote('The code around it', 'current', around.map(({ text }) => text))];
}

function entry({ thread, block, own, anchor: exact, where, lines, earlier = [] }: OutgoingComment, number: number, quoted: boolean): MessagePart[] {
  const anchor = readable(exact, thread);
  const { path } = anchor;
  // First what is asked, then the code it is about.
  const comment: MessagePart[] = [
    ...(earlier.length > 0 ? [{ kind: 'earlier', items: earlier } as const] : []),
    ...(thread.comment.trim() === '' ? [] : [{ kind: 'comment', text: thread.comment.trim() } as const]),
  ];
  const heading = (title: string): MessagePart => ({ kind: 'heading', number, path, title, threadId: thread.id });
  if (anchor.kind === 'file') return [heading('whole file'), ...comment];

  const parts = [heading([anchor.label ?? (anchor.kind === 'meta' && 'whole file'), lines?.place ? chosenLines(lines.place) : `${anchor.kind === 'code' ? 'whole block, ' : ''}${changedLines(anchor)}`].filter(Boolean).join(' · ')), ...comment];
  const code = (role: CodeRole, title: string, text: string, diff = false) => parts.push({ kind: 'code', title, code: text, path, role, diff });
  if (own) parts.push({ kind: 'text', text: 'I changed this code myself; it is already in the file. Keep it unless my comment asks otherwise.' });
  else if (!block) parts.push({ kind: 'text', text: `${(where ?? NOT_IN_REVIEW).told} Below is what I commented on.` });
  if (block?.note) parts.push({ kind: 'text', text: `Change: ${block.note}` });
  if (lines) parts.push(...linesText(lines, path, block, quoted));
  if (lines && (lines.place || !block)) return parts;

  // Sometimes only the code around the block has to change.
  const around = thread.outside?.length && thread.code === thread.origin.code.join('\n').replaceAll('\r', '');
  const proposed = block && thread.code && !around ? proposedDiff(anchor.code, thread.code) : null;
  // Without a block, or to say what to delete, the code is the only way to tell what is meant.
  const needed = (!block && !own) || thread.code === '';
  const change = block && !own && thread.code !== '' ? changeOf(block) : null;
  const isDeleted = block?.change === 'removed';
  // Deleted lines are not in the file, so they are always quoted.
  if (change && !proposed && (quoted || isDeleted)) {
    code('change', 'Change under review', block?.isFunction ? functionText(change) : diffText(change, ({ kind }) => kind !== 'removed'), true);
  } else if (!change && !proposed) {
    const { length } = anchor.code;
    if (length > 0 && (quoted || needed)) {
      const title = !block && !own ? 'Code I commented on' : block?.inNewFile && !own ? 'New code' : 'Current code';
      const isCut = length > LONG && !needed;
      code('current', isCut ? `${title}, first ${START} of ${length} lines` : title, anchor.code.slice(0, isCut ? START : length).join('\n'));
    }
    if (anchor.removed.length > 0 && isDeleted) code('deleted', 'Deleted code', anchor.removed.join('\n'));
  }
  if (thread.code === '') parts.push({ kind: 'text', text: 'Proposed code: delete the code above.', proposal: true });
  if (proposed) code('proposed', 'Proposed code, compared with the current code', diffText(proposed, ({ kind }) => kind === 'context'), true);
  else if (thread.code && !around) code('proposed', 'Proposed code', thread.code);
  if (thread.outside?.length) {
    const changes = thread.outside.map(({ line, removed, added }) =>
      [`@@ line ${line} @@`, ...removed.map((text) => `-${text}`), ...added.map((text) => `+${text}`)].join('\n'),
    );
    code('outside', around ? 'Proposed changes elsewhere in the same file' : 'It also needs these changes in the same file', changes.join('\n'), true);
  }
  return parts;
}

const REMOVED: Record<Block['change'], string> = {
  modified: 'I restored the old code',
  added: 'I removed the added code',
  removed: 'I restored the deleted code',
};

/** The largest folder of a path where nothing is open, when it says more than one file at once. */
function verifiedFolder(path: string, verified: readonly string[], open: readonly string[]): string | null {
  for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
    const folder = path.slice(0, end + 1);
    const inside = (other: string) => other.startsWith(folder);
    if (!open.some(inside) && verified.filter(inside).length > 1) return folder;
  }
  return null;
}

function verifiedList(
  snapshot: Snapshot,
  approved: ReadonlySet<string>,
  /** Files that are not verified although the snapshot does not tell: those with a comment, and those left out of the review. */
  open: readonly string[],
): { path: string; detail: string }[] {
  const isDone = (file: FileChange) => file.blocks.length > 0 && file.blocks.every((block) => approved.has(block.id));
  const verified = snapshot.files.filter(isDone).map(({ path }) => path).filter((path) => !open.includes(path));
  const rest = [...open, ...snapshot.files.filter((file) => !isDone(file)).map(({ path }) => path)];
  const said = new Set<string>();
  return snapshot.files.flatMap((file) => {
    const done = file.blocks.filter((block) => approved.has(block.id));
    if (done.length === 0) return [];
    const folder = done.length === file.blocks.length && verified.includes(file.path) ? verifiedFolder(file.path, verified, rest) : null;
    if (folder !== null) {
      if (said.has(folder)) return [];
      said.add(folder);
      return [{ path: folder, detail: ` (all changes, ${verified.filter((path) => path.startsWith(folder)).length} files)` }];
    }
    if (done.length === file.blocks.length) return [{ path: file.path, detail: ' (all changes)' }];
    const names = done.map(
      (block) => block.label ?? block.note ?? changedLines(block),
    );
    return [{ path: file.path, detail: `: ${[...new Set(names)].join(', ')}` }];
  });
}

export function messageParts(
  comments: readonly OutgoingComment[],
  snapshot: Snapshot,
  approved: ReadonlySet<string>,
  form: MessageForm = DEFAULT_FORM,
  removed: readonly Block[] = [],
  /** Changed files the user chose not to review. */
  ignored: readonly string[] = [],
): MessagePart[] {
  const parts: MessagePart[] = [];
  const heading = (title: string) => parts.push({ kind: 'heading', number: null, path: null, title, threadId: null });
  if (comments.length > 0) parts.push({ kind: 'intro', text: INTRO });
  if (form.note.trim() !== '') {
    heading('For all changes');
    parts.push({ kind: 'text', text: form.note.trim() });
  }
  parts.push(...comments.flatMap((comment, index) => entry(comment, index + 1, form.code)));
  const verified = !form.verified ? [] : verifiedList(
    snapshot,
    // A block with a comment has its own instructions.
    new Set([...approved].filter((id) => !comments.some(({ block }) => block?.id === id))),
    [...ignored, ...comments.map(({ anchor }) => anchor.path)],
  );
  if (verified.length > 0) {
    heading('Already verified');
    parts.push({ kind: 'text', text: 'Leave these as they are. If something I ask for cannot be done without changing one, change only what is needed and tell me.' });
    parts.push({ kind: 'list', items: verified });
  }
  if (form.verified && removed.length > 0) {
    // Without this, the agent finds its change missing and makes it again.
    heading('Changes I removed, do not make them again');
    parts.push({
      kind: 'list',
      items: removed.map(({ path, label, change }) => ({
        path, detail: `${label ? `: ${label}` : ''} (${REMOVED[change]})`,
      })),
    });
  }
  if (form.reply) {
    parts.push({ kind: 'closing', text: comments.length > 0 ? 'For each number, say briefly what you changed, or why you did not.' : 'Reply briefly.' });
  }
  return parts;
}

export function composeMessage(...input: Parameters<typeof messageParts>): string {
  return `${messageParts(...input).map(markdown).join('\n\n')}\n`;
}
