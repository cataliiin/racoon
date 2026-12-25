import { cellSource, isCell } from './notebook.ts';
import type { Anchor, Block, FileChange, Snapshot, Thread } from './types.ts';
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
}

/** What the message says besides the comments. */
export interface MessageForm {
  /** Said once, about everything. */
  readonly note: string;
  /** Quote the current code of each block, not only its place. */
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

/** `outside` is written as a diff; the others are plain code. */
type CodeRole = 'current' | 'deleted' | 'proposed' | 'outside';

/** The message piece by piece: the text and the page that shows it come from the same place. */
export type MessagePart =
  /** The number is for the agent's answer; `threadId` tells which draft this starts. */
  | { readonly kind: 'heading'; readonly number: number | null; readonly path: string | null; readonly title: string; readonly threadId: string | null }
  /** `proposal`: stands for the proposed code, when that is to delete everything. */
  | { readonly kind: 'text'; readonly text: string; readonly proposal?: true }
  | { readonly kind: 'comment'; readonly text: string }
  /** Earlier requests about the same code; whether they were met is for the comment to say. */
  | { readonly kind: 'earlier'; readonly items: readonly string[] }
  | { readonly kind: 'code'; readonly title: string; readonly code: string; readonly path: string; readonly role: CodeRole }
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
    case 'text': return part.text;
    case 'comment': return `**Comment:** ${part.text}`;
    case 'earlier': return part.items.length === 1 ? `**I asked before:** ${part.items[0]}`
      : `**I asked before:**\n${part.items.map((text) => `- ${text.replaceAll('\n', '\n  ')}`).join('\n')}`;
    case 'code': {
      const language = part.role === 'outside' ? 'diff' : (/\.ipynb$/i.test(part.path) ? '' : /\.(\w+)$/.exec(part.path)?.[1]?.toLowerCase() ?? '');
      return `**${part.title}:**\n${fenced(part.code, language)}`;
    }
    case 'list': return part.items.map(({ path, detail }) => `- \`${path}\`${detail}`).join('\n');
    case 'closing': return `---\n\n${part.text}`;
  }
}

/** Cells are quoted the way they are typed, not the way the file saves them. */
function readable(anchor: Anchor, thread: Thread): Anchor {
  if (!isCell(anchor) || thread.code !== undefined) return anchor;
  return { ...anchor, code: cellSource(anchor.code) ?? anchor.code, removed: cellSource(anchor.removed) ?? anchor.removed };
}

function entry({ thread, block, own, anchor: exact, where, earlier = [] }: OutgoingComment, number: number, quoted: boolean): MessagePart[] {
  const anchor = readable(exact, thread);
  const { path } = anchor;
  const comment: MessagePart[] = [
    ...(earlier.length > 0 ? [{ kind: 'earlier', items: earlier } as const] : []),
    ...(thread.comment.trim() === '' ? [] : [{ kind: 'comment', text: thread.comment.trim() } as const]),
  ];
  const heading = (title: string): MessagePart => ({ kind: 'heading', number, path, title, threadId: thread.id });
  if (anchor.kind === 'file') return [heading('whole file'), ...comment];

  const parts = [heading([anchor.label, lineRange(anchor.newStart, anchor.newCount)].filter(Boolean).join(' · '))];
  const code = (role: CodeRole, title: string, text: string) => parts.push({ kind: 'code', title, code: text, path, role });
  if (own) parts.push({ kind: 'text', text: 'I changed this code myself; it is already in the file. Keep it unless my comment asks otherwise.' });
  else if (!block) parts.push({ kind: 'text', text: `${(where ?? NOT_IN_REVIEW).told} Below is what I commented on.` });
  if (block?.note) parts.push({ kind: 'text', text: `Change: ${block.note}` });

  // Without a block, or to say what to delete, the code is the only way to tell what is meant.
  const needed = (!block && !own) || thread.code === '';
  if (anchor.code.length > 0 && (quoted || needed)) {
    code('current', block || own ? 'Current code' : 'Code I commented on', anchor.code.join('\n'));
  }
  if (anchor.removed.length > 0 && block?.change === 'removed') code('deleted', 'Deleted code', anchor.removed.join('\n'));
  parts.push(...comment);
  if (thread.code === '') parts.push({ kind: 'text', text: 'Proposed code: delete the code above.', proposal: true });
  // Sometimes only the code around the block has to change.
  const around = thread.outside?.length && thread.code === thread.origin.code.join('\n').replaceAll('\r', '');
  if (thread.code && !around) {
    code('proposed', 'Proposed code', thread.code);
  }
  if (thread.outside?.length) {
    const changes = thread.outside.map(({ line, removed, added }) =>
      [`@@ line ${line} @@`, ...removed.map((text) => `-${text}`), ...added.map((text) => `+${text}`)].join('\n'),
    );
    code('outside', around ? 'Proposed changes elsewhere in the same file' : 'It also needs these changes in the same file', changes.join('\n'));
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
  /** Files with a comment of their own, which may ask for changes anywhere in them. */
  discussed: ReadonlySet<string>,
  /** Files that are not verified although the snapshot does not tell: those with a comment, and those left out of the review. */
  open: readonly string[],
): { path: string; detail: string }[] {
  const isDone = (file: FileChange) => file.blocks.length > 0 && file.blocks.every((block) => approved.has(block.id));
  const verified = snapshot.files.filter(isDone).map(({ path }) => path).filter((path) => !open.includes(path));
  const rest = [...open, ...snapshot.files.filter((file) => !isDone(file)).map(({ path }) => path)];
  const said = new Set<string>();
  return snapshot.files.flatMap((file) => {
    const except = discussed.has(file.path) ? ' (unless my comment on the whole file requires it)' : '';
    const done = file.blocks.filter((block) => approved.has(block.id));
    if (done.length === 0) return [];
    const folder = done.length === file.blocks.length && verified.includes(file.path) ? verifiedFolder(file.path, verified, rest) : null;
    if (folder !== null) {
      if (said.has(folder)) return [];
      said.add(folder);
      return [{ path: folder, detail: ` (all changes, ${verified.filter((path) => path.startsWith(folder)).length} files)` }];
    }
    if (done.length === file.blocks.length) return [{ path: file.path, detail: ` (all changes)${except}` }];
    const names = done.map(
      (block) => block.label ?? block.note ?? lineRange(block.newStart, block.newCount),
    );
    return [{ path: file.path, detail: `: ${[...new Set(names)].join(', ')}${except}` }];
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
  if (form.note.trim() !== '') {
    heading('For all changes');
    parts.push({ kind: 'text', text: form.note.trim() });
  }
  parts.push(...comments.flatMap((comment, index) => entry(comment, index + 1, form.code)));
  const verified = !form.verified ? [] : verifiedList(
    snapshot,
    // A block with a comment has its own instructions.
    new Set([...approved].filter((id) => !comments.some(({ block }) => block?.id === id))),
    new Set(comments.filter(({ anchor }) => anchor.kind === 'file').map(({ anchor }) => anchor.path)),
    [...ignored, ...comments.map(({ anchor }) => anchor.path)],
  );
  if (verified.length > 0) {
    heading('Do not modify, already verified');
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
    parts.push({ kind: 'closing', text: comments.length > 0 ? 'Reply briefly to each comment, by its number.' : 'Reply briefly.' });
  }
  return parts;
}

export function composeMessage(...input: Parameters<typeof messageParts>): string {
  return `${messageParts(...input).map(markdown).join('\n\n')}\n`;
}
