import type { Anchor, Block, Snapshot, Thread } from './types.ts';

export interface OutgoingComment {
  thread: Thread;
  /** Null when the comment is no longer tied to a block. */
  block: Block | null;
  /** The code in the file was written by the user, not by the agent. */
  own: boolean;
  /** The block as it is now, or as it was when last seen. */
  anchor: Anchor;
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

/** A fence longer than any run of backticks inside, so code cannot close it. */
function fenced(code: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
}

function entry({ thread, block, own, anchor }: OutgoingComment, quoted: boolean): string {
  if (anchor.kind === 'file') return `${anchor.path} (whole file)\nComment: ${thread.comment.trim()}`;
  const where = [anchor.path, anchor.label, lineRange(anchor.newStart, anchor.newCount)];
  const parts = [where.filter(Boolean).join(' · ')];
  if (own) parts.push('(I changed this code myself; it is already in the file. Keep it unless my comment asks otherwise.)');
  else if (!block) parts.push('(This block no longer exists in this form; the code below is what I commented on.)');
  if (block?.note) parts.push(`Change: ${block.note}`);

  const code = anchor.code.join('\n');
  const heading = block || own ? 'Current code' : 'Commented code';
  // Without a block, or to say what to delete, the code is the only way to tell what is meant.
  const needed = (!block && !own) || thread.code === '';
  if (anchor.code.length > 0 && (quoted || needed)) parts.push(`${heading}:\n${fenced(code)}`);
  if (anchor.removed.length > 0 && block?.change === 'removed') {
    parts.push(`Deleted code:\n${fenced(anchor.removed.join('\n'))}`);
  }
  if (thread.comment.trim() !== '') parts.push(`Comment: ${thread.comment.trim()}`);
  if (thread.code !== undefined) {
    const how =
      thread.mode === 'exact'
        ? 'use it exactly as is and adapt the rest: calls, tests'
        : 'sketch: follow the direction, but you may improve the code';
    parts.push(
      thread.code === ''
        ? 'Proposed code: delete the code above.'
        : `Proposed code (${how}):\n${fenced(thread.code)}`,
    );
  }
  if (thread.outside?.length) {
    const changes = thread.outside.map(({ line, removed, added }) =>
      [`@@ line ${line} @@`, ...removed.map((text) => `-${text}`), ...added.map((text) => `+${text}`)].join('\n'),
    );
    parts.push(`It also needs these changes in the same file:\n${fenced(changes.join('\n'))}`);
  }
  return parts.join('\n');
}

function verifiedList(
  snapshot: Snapshot,
  approved: ReadonlySet<string>,
  /** Files with a comment of their own, which may ask for changes anywhere in them. */
  discussed: ReadonlySet<string>,
): string[] {
  return snapshot.files.flatMap((file) => {
    const except = discussed.has(file.path) ? ' (unless my comment on the whole file requires it)' : '';
    const done = file.blocks.filter((block) => approved.has(block.id));
    if (done.length === 0) return [];
    if (done.length === file.blocks.length) return [`${file.path} (all changes)${except}`];
    const names = done.map(
      (block) => block.label ?? block.note ?? lineRange(block.newStart, block.newCount),
    );
    return [`${file.path}: ${[...new Set(names)].join(', ')}${except}`];
  });
}

export function composeMessage(
  comments: readonly OutgoingComment[],
  snapshot: Snapshot,
  approved: ReadonlySet<string>,
  form: MessageForm = DEFAULT_FORM,
): string {
  const sections = comments.map((comment) => entry(comment, form.code));
  if (form.note.trim() !== '') sections.unshift(`About the whole change:\n${form.note.trim()}`);
  const verified = !form.verified ? [] : verifiedList(
    snapshot,
    // A block with a comment has its own instructions.
    new Set([...approved].filter((id) => !comments.some(({ block }) => block?.id === id))),
    new Set(comments.filter(({ anchor }) => anchor.kind === 'file').map(({ anchor }) => anchor.path)),
  );
  if (verified.length > 0) {
    sections.push(`Do not modify, already verified:\n${verified.map((item) => `- ${item}`).join('\n')}`);
  }
  if (form.reply) sections.push(comments.length > 0 ? 'Reply briefly to each comment.' : 'Reply briefly.');
  return `${sections.join('\n\n')}\n`;
}
