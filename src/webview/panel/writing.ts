import type { LineRange } from '../../core/types.ts';
import type { BlockView, CodeVersion, FileView, PanelState, ThreadView } from '../../shared/protocol.ts';
import { focusKey } from '../common/dom.ts';
import { CodeEditor } from './codeEditor.ts';
import { announce, cancelled, entries, type Entry, knownThreads, lineEntries, page, post, render, whole } from './page.ts';
import { cardOf, goTo } from './reading.ts';

// What the user is writing: comments and versions of the code, kept in step with what is saved.

/** The draft about the whole block. */
export function draftOf(block: BlockView): ThreadView | undefined {
  return block.threads.find((thread) => thread.state === 'draft' && !thread.onLines);
}

export function entryFor(block: BlockView): Entry | undefined {
  const open = entries.get(block.id);
  if (open) return open;
  const draft = draftOf(block);
  if (!draft) return undefined;
  const entry = { threadId: draft.id, comment: draft.comment };
  entries.set(block.id, entry);
  return entry;
}

function isUnchanged(block: BlockView, editor: CodeEditor): boolean {
  const { code, outside = [] } = editor.version;
  return code === block.code && outside.length === 0;
}

function closeEditor(entry: Entry): void {
  entry.editor?.destroy();
  delete entry.editor;
  delete entry.receivedCode;
  delete entry.opened;
}

export function forget(blockId: string): void {
  const entry = entries.get(blockId);
  if (entry) closeEditor(entry);
  entries.delete(blockId);
}

/** Sends what was typed in the last moments, before anything else happens. */
export function flush(): void {
  for (const { editor } of entries.values()) editor?.flush();
}

export function fileDraft(file: FileView): ThreadView | undefined {
  return file.comments.find((thread) => thread.state === 'draft');
}

/** Follows the saved comment about the file, without touching what is being typed. */
export function carryFileEntry(next: FileView | null): void {
  const draft = next ? fileDraft(next) : undefined;
  if (!next || page.fileEntry?.path !== next.path) page.fileEntry = null;
  if (draft) {
    page.fileEntry ??= { path: next!.path, threadId: draft.id, comment: draft.comment };
    page.fileEntry.threadId = draft.id;
    // Changed elsewhere, for example in the editor.
    if ((document.activeElement as HTMLElement | null)?.dataset?.['key'] !== 'comment-file') page.fileEntry.comment = draft.comment;
  } else if (page.fileEntry?.threadId) {
    page.fileEntry = null;
  }
}

export function save(blockId: string, entry: Entry): void {
  post({ type: 'draft', blockId, threadId: entry.threadId, comment: entry.comment });
}

/** Moves open editors along when their block changed under them. */
export function carryEntries(next: PanelState): void {
  const blocks = next.file?.blocks ?? [];
  const drafts = blocks.flatMap((block) => {
    const thread = draftOf(block);
    return thread ? [{ block, thread }] : [];
  });
  if (next.file?.path !== page.state?.file?.path) {
    for (const id of [...entries.keys()]) forget(id);
    cancelled.clear();
  }
  // Another block with the same change must not get what belongs to this one.
  for (const [id, { title }] of cancelled) {
    if (!blocks.some((block) => block.id === id && block.title === title)) cancelled.delete(id);
  }
  for (const [blockId, entry] of [...entries]) {
    // Blocks with the same change take over each other's id, so the draft decides whose entry this is.
    const owner = entry.threadId ? drafts.find(({ thread }) => thread.id === entry.threadId) : undefined;
    const here = owner ?? drafts.find(({ block }) => block.id === blockId);
    if (here?.block.id === blockId) {
      const { id, comment: received } = here.thread;
      entry.threadId = id;
      const typing = (document.activeElement as HTMLElement | null)?.dataset?.['key']?.endsWith(`:${blockId}`);
      if (entry.received !== undefined && entry.received !== received && !typing) {
        entry.comment = received;
      }
      entry.received = received;
      const { text } = here.thread;
      // Removed or rewritten in another place.
      if (entry.receivedCode !== undefined && entry.receivedCode !== text && entry.editor && !entry.editor.focused &&
        (text ?? here.block.code) !== entry.editor.code) closeEditor(entry);
      entry.receivedCode = text;
      continue;
    }
    const block = owner ? undefined : blocks.find((candidate) => candidate.id === blockId);
    if (block) {
      // Sent or discarded meanwhile; an editor opened just now has no draft yet.
      const writing = entry.editor && block.status !== 'ok' && (entry.editor.focused || isUnchanged(block, entry.editor));
      if (writing) {
        // Back to the code in the file: there is nothing to keep, but the editor stays.
        entry.threadId = null;
        delete entry.receivedCode;
      } else if (entry.threadId || (block.status === 'ok' && entry.comment.trim() === '')) forget(blockId);
      continue;
    }
    if (entries.get(blockId) === entry) entries.delete(blockId);
    const moved = owner ?? drafts.find(({ thread }) =>
      entry.threadId ? thread.id === entry.threadId : !knownThreads.has(thread.id),
    );
    if (!moved) {
      closeEditor(entry);
      continue;
    }
    entry.threadId = moved.thread.id;
    entries.set(moved.block.id, entry);
    if (page.activeId === blockId) page.activeId = moved.block.id;
    if (entry.comment !== moved.thread.comment) {
      save(moved.block.id, entry);
    }
  }
  for (const { thread } of drafts) knownThreads.add(thread.id);
}

/** The same for comments on lines, which their drafts name. */
export function carryLineEntries(next: PanelState): void {
  const blocks = next.file?.blocks ?? [];
  if (next.file?.path !== page.state?.file?.path) lineEntries.clear();
  const drafts = new Map(blocks.flatMap((block) => block.threads.filter((thread) => thread.state === 'draft' && thread.onLines)
    .map((thread) => [thread.id, { block, thread }] as const)));
  for (const [id, entry] of [...lineEntries]) {
    if (drafts.has(id)) continue;
    // Sent or deleted meanwhile. One that was only emptied stays open.
    const isGone = entry.received !== undefined && entry.comment.trim() !== '';
    const isLost = entry.comment.trim() === '' && !blocks.some((block) => block.id === entry.blockId && block.status !== 'ok');
    if (isGone || isLost) lineEntries.delete(id);
    else delete entry.received;
  }
  for (const [id, { block, thread: { comment, lines } }] of drafts) {
    const entry = lineEntries.get(id);
    const typing = (document.activeElement as HTMLElement | null)?.dataset?.['key'] === `line:${id}`;
    const isEdited = entry?.received !== undefined && entry.received !== comment && !typing;
    lineEntries.set(id, { blockId: block.id, lines, comment: !entry || isEdited ? comment : entry.comment, received: comment });
  }
}

export function commentOnLines(block: BlockView, lines: LineRange): void {
  if (block.status === 'ok') return;
  const same = [...lineEntries].find(([, entry]) => entry.blockId === block.id && entry.lines !== null &&
    entry.lines.side === lines.side && entry.lines.start === lines.start && entry.lines.count === lines.count);
  const id = same?.[0] ?? `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  if (!same) lineEntries.set(id, { blockId: block.id, lines, comment: '' });
  // From here on the comment says which lines it is about.
  whole.chooser.clear();
  document.getSelection()?.removeAllRanges();
  page.activeId = block.id;
  announce();
  render();
  focusKey(`line:${id}`);
}

export function closeLineComment(id: string): void {
  const block = lineEntries.get(id)?.blockId;
  lineEntries.delete(id);
  if (page.state?.file?.blocks.some(({ threads }) => threads.some((thread) => thread.id === id))) post({ type: 'discard', threadId: id });
  else render();
  readCode(block);
}

/** Gives the focus back to the code, which stays where it is. */
export function readCode(id: string | null = page.activeId): void {
  cardOf(id)?.querySelector<HTMLElement>('.diff, .prose')?.focus({ preventScroll: true });
}

export function openFileComment(): void {
  const file = page.state?.file;
  if (file?.whole && !fileDraft(file)) return openComment(file.blocks[0]!);
  if (!file || (!file.canComment && !fileDraft(file))) return;
  page.fileEntry ??= { path: file.path, threadId: null, comment: '' };
  render();
  window.scrollTo(0, 0);
  focusKey('comment-file');
}

export function closeFileComment(): void {
  page.fileEntry = null;
  render();
}

export function discardDraft(block: BlockView): void {
  const draft = draftOf(block);
  forget(block.id);
  cancelled.delete(block.id);
  if (draft) post({ type: 'discard', threadId: draft.id });
  else render();
}

export function openComment(block: BlockView): void {
  // What is OK is settled; taking the OK back comes first.
  if (block.status === 'ok') return;
  if (!entryFor(block)) entries.set(block.id, { threadId: null, comment: '' });
  page.activeId = block.id;
  announce();
  render();
  focusKey(`comment:${block.id}`);
}

function idOf(entry: Entry): string {
  return [...entries].find(([, other]) => other === entry)?.[0] ?? '';
}

export const PROPOSE = 'Write your version here, for the agent or straight to the file';

/**
 * Opens the code of the block for writing, right here.
 * @param start what to begin with, instead of the draft or the code in the file
 */
export function openCode(block: BlockView, start?: CodeVersion): void {
  if (block.status === 'ok' || !block.canPropose || !page.state?.file) return;
  cancelled.delete(block.id);
  const entry = entryFor(block) ?? { threadId: null, comment: '' };
  entries.set(block.id, entry);
  const draft = draftOf(block);
  const before: CodeVersion = {
    code: draft?.text ?? block.code,
    // Lines that are no longer the ones in the file stay in the draft as they are.
    ...(draft?.outsideFits && draft.outside.length > 0 && { outside: draft.outside }),
    version: block.version,
  };
  entry.opened ??= before;
  entry.editor ??= new CodeEditor({
    path: page.state.file.path,
    label: `Your version of ${block.title}`,
    original: block.code,
    old: block.oldCode,
    start: start ?? before,
    saved: before,
    firstLine: block.firstLine,
    words: () => (page.state?.file?.blocks ?? []).flatMap(({ lines }) => lines.flatMap(({ spans }) => spans.map(([text]) => text))).join(' '),
    save: (version) => post({ type: 'code', blockId: idOf(entry), threadId: entry.threadId, ...version }),
    color: (code, above, below) => post({ type: 'colors', blockId: idOf(entry) || block.id, code, above, below }),
    around: (above, below) => post({ type: 'around', blockId: idOf(entry) || block.id, above, below }),
    leave: () => {
      const { editor } = entry;
      if (editor && isUnchanged(block, editor) && entry.comment === '' && !entry.threadId) {
        forget(idOf(entry));
        render();
      }
      if (page.activeId) goTo(page.activeId);
    },
  });
  page.activeId = block.id;
  announce();
  render();
  entry.editor.focus();
  entry.editor.flush();
}

/** The draft as known now; the page is not rebuilt while the user types. */
function savedDraft(block: BlockView): ThreadView | undefined {
  const latest = page.state?.file?.blocks.find(({ id }) => id === block.id);
  return latest && draftOf(latest);
}

/** Closes the editor; the version stays as a draft for the agent. */
export function finishCode(block: BlockView, entry: Entry): void {
  const unchanged = entry.editor !== undefined && isUnchanged(block, entry.editor);
  entry.editor?.flush();
  closeEditor(entry);
  if (unchanged && entry.comment === '' && !savedDraft(block)) forget(block.id);
  render();
  goTo(block.id);
}

export function writeCode(block: BlockView, entry: Entry): void {
  if (!entry.editor) return;
  const { version } = entry.editor;
  entry.editor.flush();
  post({ type: 'writeCode', blockId: block.id, threadId: entry.threadId, ...version });
  // If it cannot be written, it is still there as a draft.
  closeEditor(entry);
  render();
  goTo(block.id);
}

/** Goes back to what was there before writing; Undo opens the dropped version again. */
export function cancelCode(block: BlockView, entry: Entry): void {
  const { editor, opened = { code: block.code } } = entry;
  if (!editor) return;
  const { version } = editor;
  editor.flush();
  closeEditor(entry);
  if (JSON.stringify([version.code, version.outside ?? []]) !== JSON.stringify([opened.code, opened.outside ?? []])) {
    cancelled.set(block.id, { version, title: block.title });
    page.lastCancelled = block.id;
    post({
      type: 'code', blockId: block.id, threadId: entry.threadId, code: opened.code,
      ...(version.outside && { ...version, code: opened.code, outside: opened.outside ?? [] }),
    });
  }
  if (entry.comment === '' && !savedDraft(block)) forget(block.id);
  render();
  goTo(block.id);
}

export function continueCode(block: BlockView, entry: Entry): void {
  entry.editor?.flush();
  closeEditor(entry);
  render();
  post({ type: 'propose', blockId: block.id });
}

/** Takes back what was done last, wherever it was: after a decision the page has moved on to the next block. */
export function undoLast(): void {
  const block = page.state?.file?.blocks.find(({ id }) => id === page.lastCancelled);
  const dropped = block && cancelled.get(block.id);
  if (dropped) openCode(block, dropped.version);
  else post({ type: 'undoLast' });
}
