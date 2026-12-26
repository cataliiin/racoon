import type { OutsideChange } from '../../core/edits/proposal.ts';
import type { LineRange } from '../../core/types.ts';
import type {
  BlockView, CodeVersion, FileView, LineView, PanelState, Status, ThreadView, ToExtension, ToPanel,
} from '../../shared/protocol.ts';
import { CODE_VIEWS, type CodeView, type ReviewView } from '../../shared/codeView.ts';
import { blockCode, plainCode, proposedCode } from '../common/code.ts';
import { CodeEditor } from './codeEditor.ts';
import { bringIntoView, bringToTop, button, focusKey, h, swap, textarea } from '../common/dom.ts';
import type { Hints, KeyAction } from '../../shared/shortcuts.ts';
import { isHeld, reportFocus } from '../common/keys.ts';
import { LineChooser, rangeText, rowOf } from './lines.ts';
import { mediaPreview, receiveMedia } from './media.ts';
import { cellParts } from './cell.ts';
import { blockPreview } from './preview.ts';

declare function acquireVsCodeApi(): { postMessage(message: ToExtension): void };

const vscode = acquireVsCodeApi();
/** Decisions, for Undo: a version dropped before them is no longer the last thing that was done. */
const DECIDING: ReadonlySet<ToExtension['type']> = new Set(['approve', 'revert', 'writeCode', 'apply', 'discard', 'withdraw']);
const post = (message: ToExtension): void => {
  if (DECIDING.has(message.type)) lastCancelled = null;
  vscode.postMessage(message);
};

/** What is being written. It is newer than what the extension has saved. */
interface Entry {
  threadId: string | null;
  comment: string;
  /** The draft as last received, to notice when it is edited elsewhere. */
  received?: string;
  /** Open while the user writes their version of the code. */
  editor?: CodeEditor;
  receivedCode?: string | null;
  /** The version when the editor was opened. */
  opened?: CodeVersion;
}

/** A comment on some lines, by the name of its draft, which it has before it is saved. */
interface LineEntry {
  blockId: string;
  /** Null when the lines are gone. */
  lines: LineRange | null;
  comment: string;
  received?: string;
}

const STATUS: Record<Status, string> = {
  needs_review: 'To review', draft: 'Draft', sent: 'Sent', ok: 'Ok',
};

const REVERTS: Record<string, string> = {
  modified: 'Puts the old code back into the file.',
  'new code': 'Takes the added code out of the file.',
  'deleted code': 'Puts the deleted code back into the file.',
};

const app = document.getElementById('app')!;
let hints: Hints = {};
const entries = new Map<string, Entry>();
const lineEntries = new Map<string, LineEntry>();
/** The comment being written about the whole file. */
let fileEntry: { path: string; threadId: string | null; comment: string } | null = null;
/** Versions dropped with Cancel, until something else is written. */
const cancelled = new Map<string, { readonly version: CodeVersion; readonly title: string }>();
/** The block whose version was dropped, as long as nothing was decided after it. */
let lastCancelled: string | null = null;
/** Everything in the file was Ok when it was opened: it is here to be read again, not to be finished. */
let openedDone = false;
/** Blocks folded or unfolded by hand, or opened from the list. */
const folds = new Map<string, boolean>();
const knownThreads = new Set<string>();
let state: PanelState | null = null;
let activeId: string | null = null;
let announcedId: string | null = null;
let rendered = '';

// --- Keeping what is written in step with the list ---

/** The draft about the whole block. */
function draftOf(block: BlockView): ThreadView | undefined {
  return block.threads.find((thread) => thread.state === 'draft' && !thread.onLines);
}

function entryFor(block: BlockView): Entry | undefined {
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

function forget(blockId: string): void {
  const entry = entries.get(blockId);
  if (entry) closeEditor(entry);
  entries.delete(blockId);
}

/** Sends what was typed in the last moments, before anything else happens. */
function flush(): void {
  for (const { editor } of entries.values()) editor?.flush();
}

function fileDraft(file: FileView): ThreadView | undefined {
  return file.comments.find((thread) => thread.state === 'draft');
}

/** Follows the saved comment about the file, without touching what is being typed. */
function carryFileEntry(next: FileView | null): void {
  const draft = next ? fileDraft(next) : undefined;
  if (!next || fileEntry?.path !== next.path) fileEntry = null;
  if (draft) {
    fileEntry ??= { path: next!.path, threadId: draft.id, comment: draft.comment };
    fileEntry.threadId = draft.id;
    // Changed elsewhere, for example in the editor.
    if ((document.activeElement as HTMLElement | null)?.dataset?.['key'] !== 'comment-file') fileEntry.comment = draft.comment;
  } else if (fileEntry?.threadId) {
    fileEntry = null;
  }
}

function save(blockId: string, entry: Entry): void {
  post({ type: 'draft', blockId, threadId: entry.threadId, comment: entry.comment });
}

/** Moves open editors along when their block changed under them. */
function carryEntries(next: PanelState): void {
  const blocks = next.file?.blocks ?? [];
  const drafts = blocks.flatMap((block) => {
    const thread = draftOf(block);
    return thread ? [{ block, thread }] : [];
  });
  if (next.file?.path !== state?.file?.path) {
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
    if (activeId === blockId) activeId = moved.block.id;
    if (entry.comment !== moved.thread.comment) {
      save(moved.block.id, entry);
    }
  }
  for (const { thread } of drafts) knownThreads.add(thread.id);
}

/** The same for comments on lines, which their drafts name. */
function carryLineEntries(next: PanelState): void {
  const blocks = next.file?.blocks ?? [];
  if (next.file?.path !== state?.file?.path) lineEntries.clear();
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

// --- Comments ---

function commentOnLines(block: BlockView, lines: LineRange): void {
  if (block.status === 'ok') return;
  const same = [...lineEntries].find(([, entry]) => entry.blockId === block.id && entry.lines !== null &&
    entry.lines.side === lines.side && entry.lines.start === lines.start && entry.lines.count === lines.count);
  const id = same?.[0] ?? `line-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  if (!same) lineEntries.set(id, { blockId: block.id, lines, comment: '' });
  // From here on the comment says which lines it is about.
  chooser.clear();
  document.getSelection()?.removeAllRanges();
  activeId = block.id;
  announce();
  render();
  focusKey(`line:${id}`);
}

function closeLineComment(id: string): void {
  const block = lineEntries.get(id)?.blockId;
  lineEntries.delete(id);
  if (state?.file?.blocks.some(({ threads }) => threads.some((thread) => thread.id === id))) post({ type: 'discard', threadId: id });
  else render();
  readCode(block);
}

/** Gives the focus back to the code, which stays where it is. */
function readCode(id: string | null = activeId): void {
  cardOf(id)?.querySelector<HTMLElement>('.diff, .prose')?.focus({ preventScroll: true });
}

function lineComposer(id: string, { blockId, lines, comment }: LineEntry, draft: ThreadView | undefined): HTMLElement {
  const subject = draft?.subject ?? (lines ? rangeText(lines).replace(/^./, (letter) => letter.toUpperCase()) : '');
  const field = textarea(`line:${id}`, `Comment on ${subject}, for the agent`, comment, (value) => {
    const entry = lineEntries.get(id);
    if (!entry) return;
    entry.comment = value;
    // Known by its name; the lines only matter for a new one.
    if (entry.lines) post({ type: 'lineDraft', blockId: entry.blockId, threadId: id, lines: entry.lines, comment: value });
    else if (value.trim() !== '') post({ type: 'comment', threadId: id, comment: value });
  });
  field.placeholder = lines?.count === 1 ? 'What should the agent change on this line?' : 'What should the agent change here?';
  return h('section', { class: 'composer', attributes: { 'aria-label': 'Draft', 'data-of': blockId } },
    h('div', { class: 'row label' }, 'Your comment', h('span', { class: 'quiet' }, subject)),
    field,
    h('div', { class: 'row quiet' }, draft ? 'Draft saved' : 'Saved as you type', h('span', { class: 'space' }),
      button(draft ? 'Delete draft' : 'Close', () => closeLineComment(id), {
        key: `discard-line:${id}`, class: 'link',
        ...(draft && { title: `Deletes your comment.${hints.undo ? ` ${hints.undo} brings it back.` : ''}` }),
      })));
}

/** The comments on lines of a block, each with where it belongs. */
function lineNotes(block: BlockView): { readonly lines: LineRange | null; readonly element: HTMLElement }[] {
  const note = (id: string, status: 'draft' | 'sent', ...children: (Node | false | undefined)[]) =>
    h('div', { class: `line-note ${status}`, attributes: { 'data-thread': id } }, ...children);
  const threads = block.threads.filter(({ onLines }) => onLines);
  const drafts = [...lineEntries].filter(([, { blockId }]) => blockId === block.id).map(([id, entry]) => {
    const draft = threads.find((thread) => thread.id === id);
    if (inOld()) return { lines: null, element: note(id, 'draft', draft && shownDraft(draft)) };
    return { lines: entry.lines, element: note(id, 'draft', draft?.changed && changedWarning(draft), lineComposer(id, entry, draft)) };
  });
  const sent = threads.filter(({ state: at }) => at === 'sent')
    .map((thread) => ({ lines: inOld() ? null : thread.lines, element: note(thread.id, 'sent', history(thread, block)) }));
  return [...sent, ...drafts].sort((a, b) => (a.lines?.start ?? 0) - (b.lines?.start ?? 0));
}

/** Puts the comments on lines right under them, and returns those whose lines are not in sight. */
function placeNotes(block: BlockView, code: HTMLElement | false): HTMLElement[] {
  const rest: HTMLElement[] = [];
  const panes = code ? [...code.querySelectorAll('.lines')].map((pane) => ({ pane, rows: [...pane.children] })) : [];
  const last = new Map<Element, Element>();
  for (const { lines, element } of lineNotes(block)) {
    const end = code && lines && block.commentable ? rowOf(code, lines.side, lines.start + lines.count - 1) : null;
    if (!end || !lines) {
      rest.push(element);
      continue;
    }
    for (let number = lines.start; number < lines.start + lines.count; number++) rowOf(code as HTMLElement, lines.side, number)?.classList.add('commented');
    const index = panes.map(({ rows }) => rows.indexOf(end)).find((at) => at >= 0)!;
    for (const { rows } of panes) {
      const row = rows[index]!;
      // The other version, next to it, leaves the same room.
      const added = rows.includes(end) ? element : h('div', { class: 'room', attributes: { 'aria-hidden': 'true' } });
      (last.get(row) ?? row).after(added);
      last.set(row, added);
      if (added !== element) new ResizeObserver(() => (added.style.height = `${element.getBoundingClientRect().height}px`)).observe(element);
    }
  }
  return rest;
}

function openFileComment(): void {
  const file = state?.file;
  if (file?.whole && !fileDraft(file)) return openComment(file.blocks[0]!);
  if (!file || (!file.canComment && !fileDraft(file))) return;
  fileEntry ??= { path: file.path, threadId: null, comment: '' };
  render();
  window.scrollTo(0, 0);
  focusKey('comment-file');
}

function closeFileComment(): void {
  fileEntry = null;
  render();
}

function fileCard(file: FileView): HTMLElement | null {
  const sent = file.comments.filter((thread) => thread.state === 'sent');
  const entry = fileEntry;
  if (sent.length === 0 && !entry) return null;
  const draft = fileDraft(file);
  const card = h('article', { class: `block ${entry ? 'draft' : 'sent'}`, attributes: { 'aria-label': 'Comment on the whole file' } });
  card.append(h('div', { class: 'head' }, h('span', { class: 'title' }, 'Whole file')), ...sent.map((thread) => history(thread)));
  if (entry && inOld()) {
    if (draft) card.append(shownDraft(draft));
  } else if (entry) {
    const comment = textarea('comment-file', 'Comment on the whole file, for the agent', entry.comment, (value) => {
      entry.comment = value;
      post({ type: 'fileDraft', path: entry.path, threadId: entry.threadId, comment: value });
    });
    comment.placeholder = 'What should the agent change in this file?';
    card.append(h(
      'section',
      { class: 'composer', attributes: { 'aria-label': 'Draft' } },
      comment,
      h(
        'div',
        { class: 'row quiet' },
        draft ? 'Draft saved' : 'Saved as you type',
        h('span', { class: 'space' }),
        button(draft ? 'Delete draft' : 'Close', () => {
          if (draft) post({ type: 'discard', threadId: draft.id });
          else closeFileComment();
        }, { key: 'discard-file', class: 'link' }),
      ),
    ));
  }
  return card;
}

/** What was asked. Once the code of a block has changed, Ok and a new comment say everything there is to say. */
function history(thread: ThreadView, block?: BlockView): HTMLElement {
  const answered = thread.changed && block !== undefined;
  const news = thread.own && !thread.changed ? 'about code you wrote'
    : !thread.changed ? (thread.blockChanged && block ? 'the block changed, but not here' : 'the code has not changed yet')
    : !block ? 'the file has changed since'
    : thread.continued ? 'goes along with your new comment' : '';
  return h(
    'section',
    { class: 'history', attributes: { 'aria-label': 'Sent comment' } },
    h(
      'div',
      { class: 'history-head' },
      asked(thread),
      // The card of a comment on the file already says so.
      h('span', { class: 'quiet' }, [block && thread.subject, news].filter(Boolean).join(' · ')),
      h('span', { class: 'space' }),
      !thread.changed && !inOld() && button('Ask again', () => post({ type: 'resend', threadId: thread.id }), {
        key: `resend:${thread.id}`, class: 'link', title: 'Turns it back into a draft, with the current code',
      }),
      !answered && !inOld() && button('Done', () => post({ type: 'discard', threadId: thread.id }), {
        key: `dismiss:${thread.id}`, class: 'link', title: 'Closes the request without marking the block Ok',
      }),
    ),
    thread.comment && h('p', { class: 'comment' }, thread.comment),
    earlierRequests(thread),
    thread.code !== null && h('details', { key: `proposed:${thread.id}` }, h('summary', {}, 'The code you proposed'), proposedCode(thread.code)),
    answered && !block.news?.lines && thread.oldCode && h('details', { key: `then:${thread.id}` }, h('summary', {}, 'The code back then'), plainCode(thread.oldCode)),
  );
}

/** A draft where it can only be read. */
function shownDraft({ id, subject, comment, code }: ThreadView): HTMLElement {
  return h('section', { class: 'history', attributes: { 'aria-label': 'Draft' } },
    h('div', { class: 'history-head' }, h('strong', {}, 'Your draft'), h('span', { class: 'quiet' }, subject)),
    comment && h('p', { class: 'comment' }, comment),
    code !== null && h('details', { key: `drafted:${id}` }, h('summary', {}, 'Your code'), proposedCode(code)));
}

/** Ok closes these too, so they are at hand when the code is read again. */
function earlierRequests({ id, earlier }: ThreadView): HTMLElement | false {
  return earlier.length > 0 && h('details', { key: `earlier:${id}` },
    h('summary', {}, earlier.length === 1 ? '1 earlier request' : `${earlier.length} earlier requests`),
    h('ol', { class: 'earlier' }, ...earlier.map((text) => h('li', { class: 'comment' }, text))));
}

/** The number is the one the agent answers by. */
function asked({ number }: ThreadView): HTMLElement {
  return h('strong', {}, number === null ? 'You asked' : `You asked #${number}`);
}

/** The text being typed is newer than the one that has just arrived. */
function typedIn(key: string, received: string): string {
  const focused = document.activeElement;
  return focused instanceof HTMLTextAreaElement && focused.dataset['key'] === key ? focused.value : received;
}

/** A comment that has no block left to be under: what became of its code, and what can be done about it. */
function loose(thread: ThreadView): HTMLElement {
  const { id, where } = thread;
  const draft = thread.state === 'draft';
  const active = id === activeId;
  const card = h('article', {
    class: `block ${thread.state}${active ? ' active' : ''}`,
    attributes: { 'data-block': id, 'aria-label': `Comment: ${thread.subject}, ${where?.text ?? ''}`, ...(active && { 'aria-current': 'true' }) },
  }, h('div', { class: 'head row', attributes: { tabindex: '-1' } },
    h('span', { class: 'title' }, thread.subject), h('span', { class: 'quiet' }, where?.text ?? '')));
  card.addEventListener('focusin', () => setActive(id));
  card.addEventListener('mousedown', () => setActive(id));

  const about = h('div', { class: 'history' });
  if (draft) {
    const key = `loose:${id}`;
    const field = textarea(key, 'Comment for the agent', typedIn(key, thread.comment), (comment) => {
      // Emptying it on the way to other words must not delete the draft.
      if (comment.trim() !== '' || thread.code !== null) post({ type: 'comment', threadId: id, comment });
    });
    about.append(field);
  } else {
    about.append(asked(thread));
    if (thread.comment) about.append(h('p', { class: 'comment' }, thread.comment));
  }
  const earlier = earlierRequests(thread);
  if (earlier) about.append(earlier);
  if (thread.code !== null) about.append(h('details', { key: `proposed:${thread.id}` }, h('summary', {}, 'The code you proposed'), proposedCode(thread.code)));
  if (thread.oldCode) about.append(h('details', { key: `about:${thread.id}` }, h('summary', {}, 'The code you commented on'), plainCode(thread.oldCode)));
  card.append(about, h('div', { class: 'actions row' },
    draft ? button('Delete draft', () => post({ type: 'discard', threadId: id }), { key: `dismiss:${id}`, shortcut: hints.deleteDraft })
      : button('Done', () => post({ type: 'discard', threadId: id }), {
        key: `dismiss:${id}`, class: 'primary', title: 'It is settled, or you no longer need it',
      }),
    !draft && button('Ask again', () => post({ type: 'resend', threadId: id }), {
      key: `resend:${id}`, title: 'Turns it back into a draft, for the next message',
    }),
    h('span', { class: 'space' }),
    where?.canOpen && button('Go to code', () => post({ type: 'goToCode', threadId: id }), {
      key: `code:${id}`, class: 'link', shortcut: hints.open,
    })));
  return card;
}

/** What a proposal changes away from its block. */
function elsewhere(changes: readonly OutsideChange[], title: string): (Node | false)[] {
  const line = (kind: LineView['kind'], text: string, oldNo: number | null = null): LineView =>
    ({ kind, oldNo, newNo: null, spans: [[text, '', false]] });
  return changes.length === 0 ? [] : [
    h('div', { class: 'row label' }, title),
    proposedCode(changes.flatMap(({ line: at, removed, added }, index) => [
      ...(index > 0 ? [line('gap', '⋯')] : []),
      ...removed.map((text, offset) => line('removed', text, at + offset)),
      // A line that is only added has no number of its own; tell where it goes.
      ...added.map((text, offset) => line('added', text, removed.length === 0 && offset === 0 ? at : null)),
    ])),
  ];
}

function discardDraft(block: BlockView): void {
  const draft = draftOf(block);
  forget(block.id);
  cancelled.delete(block.id);
  if (draft) post({ type: 'discard', threadId: draft.id });
  else render();
}

function composer(block: BlockView, entry: Entry): HTMLElement {
  const draft = draftOf(block);
  const comment = textarea(`comment:${block.id}`, 'Comment for the agent', entry.comment, (value) => {
    entry.comment = value;
    save(block.id, entry);
  });
  const { editor } = entry;
  comment.placeholder = editor || draft?.code ? 'Add a comment (optional)' : 'What should the agent change?';

  const discard = button(draft ? 'Delete draft' : 'Close', () => discardDraft(block), {
    ...(draft && { shortcut: hints.deleteDraft }),
    key: `discard:${block.id}`, ...(!draft?.code && { class: 'link' }),
    ...(draft && { title: `Deletes your ${[draft.code && 'code', draft.comment.trim() && 'comment'].filter(Boolean).join(' and ')}.${hints.undo ? ` ${hints.undo} brings it back.` : ''}` }),
  });

  // The comment stays below the code, whether it is being edited or not.
  const parts: (Node | false)[] = [h('div', { class: 'row label' }, 'Your comment', h('span', { class: 'quiet' }, block.subject)), comment];
  if (editor) {
    parts.unshift(
      h('div', { class: 'row label' }, 'Your version', h('span', { class: 'quiet' }, 'The agent gets it with your next message'),
        h('span', { class: 'space' }), editor.from, editor.tools),
      editor.dom,
      h('div', { class: 'row' },
        button('Done', () => finishCode(block, entry), {
          key: `done:${block.id}`, shortcut: hints.done, title: 'Keeps your version for the agent and closes the editor',
        }),
        button('Write to file', () => writeCode(block, entry), {
          key: `apply:${block.id}`, shortcut: hints.write, title: 'Writes your version to the file now, without the agent, and marks the block Ok',
        }),
        button('Cancel', () => cancelCode(block, entry), {
          key: `cancel:${block.id}`, shortcut: hints.cancel, title: 'Goes back to what was here before you started writing',
        }),
        h('span', { class: 'space' }),
        button('Continue in VS Code editor', () => continueCode(block, entry), {
          key: `full:${block.id}`, shortcut: hints.open, class: 'link', title: 'For suggestions and errors from the language support',
        })),
    );
  } else if (draft?.code) {
    const onlyAround = draft.outside.length > 0 && draft.code.length > 0 &&
      draft.code.every(({ kind }) => kind === 'context' || kind === 'gap');
    parts.unshift(
      ...(onlyAround ? [] : [h('div', { class: 'row label' }, 'Your code'), proposedCode(draft.code)]),
      ...elsewhere(draft.outside, onlyAround ? 'Your changes elsewhere in this file' : 'Also elsewhere in this file'),
      h('div', { class: 'row' },
        button('Edit code', () => openCode(block), { key: `edit:${block.id}`, shortcut: hints.propose }),
        button('Write to file', () => post({ type: 'apply', threadId: draft.id }), {
          key: `apply:${block.id}`, shortcut: hints.write, disabled: draft.changed,
          title: 'Writes your code to the file now, without the agent. A comment stays, about the new code.',
        }),
        discard),
    );
  }
  return h(
    'section',
    { class: 'composer', attributes: { 'aria-label': 'Draft' } },
    ...parts,
    h(
      'div',
      { class: 'row quiet' },
      draft ? 'Draft saved' : 'Saved as you type',
      h('span', { class: 'space' }),
      // While writing, Cancel comes first; with code, it is next to the other actions.
      !editor && !draft?.code && discard,
    ),
  );
}

// --- Blocks ---

/** An image, or a file that was only renamed, is commented on as a file. */
function commentOn({ subject }: BlockView): string {
  return subject === 'Whole file' ? 'Comment on file' : 'Comment on block';
}

function openComment(block: BlockView): void {
  // What is OK is settled; taking the OK back comes first.
  if (block.status === 'ok') return;
  if (!entryFor(block)) entries.set(block.id, { threadId: null, comment: '' });
  activeId = block.id;
  announce();
  render();
  focusKey(`comment:${block.id}`);
}

function idOf(entry: Entry): string {
  return [...entries].find(([, other]) => other === entry)?.[0] ?? '';
}

const PROPOSE = 'Write your version here, for the agent or straight to the file';

/**
 * Opens the code of the block for writing, right here.
 * @param start what to begin with, instead of the draft or the code in the file
 */
function openCode(block: BlockView, start?: CodeVersion): void {
  if (block.status === 'ok' || !block.canPropose || !state?.file) return;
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
    path: state.file.path,
    label: `Your version of ${block.title}`,
    original: block.code,
    old: block.oldCode,
    start: start ?? before,
    saved: before,
    firstLine: block.firstLine,
    words: () => (state?.file?.blocks ?? []).flatMap(({ lines }) => lines.flatMap(({ spans }) => spans.map(([text]) => text))).join(' '),
    save: (version) => post({ type: 'code', blockId: idOf(entry), threadId: entry.threadId, ...version }),
    color: (code, above, below) => post({ type: 'colors', blockId: idOf(entry) || block.id, code, above, below }),
    around: (above, below) => post({ type: 'around', blockId: idOf(entry) || block.id, above, below }),
    leave: () => {
      const { editor } = entry;
      if (editor && isUnchanged(block, editor) && entry.comment === '' && !entry.threadId) {
        forget(idOf(entry));
        render();
      }
      if (activeId) goTo(activeId);
    },
  });
  activeId = block.id;
  announce();
  render();
  entry.editor.focus();
  entry.editor.flush();
}

/** The draft as known now; the page is not rebuilt while the user types. */
function savedDraft(block: BlockView): ThreadView | undefined {
  const latest = state?.file?.blocks.find(({ id }) => id === block.id);
  return latest && draftOf(latest);
}

/** Closes the editor; the version stays as a draft for the agent. */
function finishCode(block: BlockView, entry: Entry): void {
  const unchanged = entry.editor !== undefined && isUnchanged(block, entry.editor);
  entry.editor?.flush();
  closeEditor(entry);
  if (unchanged && entry.comment === '' && !savedDraft(block)) forget(block.id);
  render();
  goTo(block.id);
}

function writeCode(block: BlockView, entry: Entry): void {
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
function cancelCode(block: BlockView, entry: Entry): void {
  const { editor, opened = { code: block.code } } = entry;
  if (!editor) return;
  const { version } = editor;
  editor.flush();
  closeEditor(entry);
  if (JSON.stringify([version.code, version.outside ?? []]) !== JSON.stringify([opened.code, opened.outside ?? []])) {
    cancelled.set(block.id, { version, title: block.title });
    lastCancelled = block.id;
    post({
      type: 'code', blockId: block.id, threadId: entry.threadId, code: opened.code,
      ...(version.outside && { ...version, code: opened.code, outside: opened.outside ?? [] }),
    });
  }
  if (entry.comment === '' && !savedDraft(block)) forget(block.id);
  render();
  goTo(block.id);
}

function continueCode(block: BlockView, entry: Entry): void {
  entry.editor?.flush();
  closeEditor(entry);
  render();
  post({ type: 'propose', blockId: block.id });
}

/** Takes back what was done last, wherever it was: after a decision the page has moved on to the next block. */
function undoLast(): void {
  const block = state?.file?.blocks.find(({ id }) => id === lastCancelled);
  const dropped = block && cancelled.get(block.id);
  if (dropped) openCode(block, dropped.version);
  else post({ type: 'undoLast' });
}

/** The key under which the parts of a new file are folded: all those that are Ok together. */
const PARTS = 'parts';

/** The parts of a new file, or nothing when each block has its own card. */
function partsOf(file: FileView | null | undefined): readonly BlockView[] {
  return file?.onePiece ? file.blocks.filter((block) => !block.reverted) : [];
}

/** While a file is being reviewed, what is Ok makes room for the rest. */
function isFolded(block: BlockView): boolean {
  if (partsOf(state?.file).includes(block)) return block.status === 'ok' && !entries.has(block.id) && !(folds.get(PARTS) ?? openedDone);
  return block.status === 'ok' && !entries.has(block.id) && (folds.get(block.id) ?? !openedDone);
}

/** Blocks shown whole although it is known what is new in them. */
const wholes = new Set<string>();

/** Says why a block is back, and offers the rest of its change. */
function newsRow({ id, news }: BlockView): HTMLElement | false {
  if (!news || inOld()) return false;
  const whole = wholes.has(id);
  return h('div', { class: 'news row', attributes: { role: 'status' } },
    h('strong', {}, news.text),
    h('span', { class: 'quiet' }, news.lines && !whole ? 'only what is new' : 'the whole change'),
    h('span', { class: 'space' }),
    news.lines && button(whole ? 'Show only what is new' : 'Show whole change', () => {
      if (whole) wholes.delete(id);
      else wholes.add(id);
      setActive(id);
      render();
    }, { key: `news:${id}`, class: 'link' }));
}

/** The code to read: what is new since the last decision, or else all of the change. */
function codeOf(block: BlockView, view: CodeView): HTMLElement | false {
  const lines = wholes.has(block.id) || view === 'old' ? null : block.news?.lines;
  // New lines can only be told apart where the old ones are shown too.
  if (lines) return blockCode({ ...block, lines }, view === 'sideBySide' ? view : 'changes', true);
  if (block.preview && state?.preview) return blockPreview(block, view);
  return block.lines.length > 0 && blockCode(block, view);
}

function changedWarning(draft: ThreadView): HTMLElement {
  return h('div', { class: 'warning', attributes: { role: 'status' } },
    h('span', {}, 'Check that your comment still fits.'),
    h('span', { class: 'space' }),
    button('Keep comment', () => post({ type: 'acknowledge', threadId: draft.id }), { key: `ack:${draft.id}`, class: 'link' }));
}

function droppedVersion(block: BlockView): HTMLElement {
  return h('div', { class: 'row history', attributes: { role: 'status' } },
    h('span', { class: 'quiet' }, 'You dropped your version.'),
    button('Undo', () => openCode(block, cancelled.get(block.id)?.version), {
      key: `restore:${block.id}`, ...(lastCancelled === block.id && { shortcut: hints.undo }), class: 'link',
    }));
}

function blockCard(block: BlockView, position: string): HTMLElement {
  const entry = entryFor(block);
  const folded = isFolded(block);
  const text = block.reverted?.done ?? STATUS[block.status];
  const head = h(
    'button',
    {
      class: 'head',
      key: `head:${block.id}`,
      attributes: { type: 'button', 'aria-expanded': String(!folded) },
      onClick: () => {
        activeId = block.id;
        announce();
        if (block.status === 'ok') folds.set(block.id, !folded);
        render();
      },
    },
    position !== '' && h('span', { class: 'quiet position' }, position),
    h('span', { class: 'title' }, block.title),
    h('span', { class: 'quiet' }, [block.place, block.change !== 'modified' && block.change].filter(Boolean).join(' · ')),
    block.added > 0 && h('span', { class: 'plus' }, `+${block.added}`),
    block.removed > 0 && h('span', { class: 'minus' }, `−${block.removed}`),
    h('span', { class: 'space' }),
    // Most blocks wait to be read; only the others need a word.
    (block.status !== 'needs_review' || block.edited) && h('span', { class: 'quiet' },
      [block.edited && 'Edited by you', block.status !== 'needs_review' && text].filter(Boolean).join(' · ')),
  );
  const card = h('article', {
    class: `block ${block.status}${block.id === activeId ? ' active' : ''}`,
    attributes: { 'data-block': block.id, ...(block.id === activeId && { 'aria-current': 'true' }), 'aria-label': `Block ${position.replace('/', ' of ')}, ${block.title}, ${text}` },
  });
  card.append(head);
  card.addEventListener('focusin', () => setActive(block.id));
  card.addEventListener('mousedown', () => setActive(block.id));
  const { reverted } = block;
  const undo = reverted && !inOld() && h('div', { class: 'row actions' },
    button(reverted.undo, () => post({ type: 'withdraw', blockId: block.id }), {
      key: `withdraw:${block.id}`, title: 'Puts the change back into the file, to be reviewed again',
    }));
  if (folded) {
    if (undo) card.append(undo);
    return card;
  }

  const draft = draftOf(block);
  card.append(...block.threads.filter((thread) => thread.state === 'sent' && !thread.onLines).map((thread) => history(thread, block)));
  const news = newsRow(block);
  if (news) card.append(news);
  if (block.note) card.append(h('p', { class: 'note' }, block.note));
  if (state?.file?.whole && state.file.media) card.append(preview(state.file));
  const code = codeOf(block, state?.view ?? 'changes');
  const notes = placeNotes(block, code);
  if (code) card.append(code);
  if (block.cell) card.append(...cellParts(block.id, block.cell, state!.view));
  if (block.edited && block.edited.before !== null) {
    card.append(h('section', { class: 'history' },
      h('details', { key: `edited:${block.id}` }, h('summary', {}, 'The code before your edit'),
        block.edited.before === '' ? h('p', { class: 'note' }, 'There was no code here.') : plainCode(block.edited.before))));
  }
  card.append(...notes);
  if (inOld()) {
    if (draft) card.append(shownDraft(draft));
    return card;
  }
  if (draft?.changed) card.append(changedWarning(draft));
  if (entry) card.append(composer(block, entry));
  if (undo) {
    card.append(undo);
    return card;
  }
  if (cancelled.has(block.id)) card.append(droppedVersion(block));
  card.append(
    h(
      'div',
      { class: 'row actions' },
      block.status === 'ok'
        ? button(block.edited ? 'Undo' : 'Undo Ok', () => post({ type: 'withdraw', blockId: block.id }), { key: `withdraw:${block.id}` })
        : button('Ok', () => post({ type: 'approve', blockId: block.id }), {
            key: `ok:${block.id}`, shortcut: hints.ok, class: 'primary', title: 'I read it and it is fine; go to the next one',
          }),
      block.status !== 'ok' && !entry && button(commentOn(block), () => openComment(block), { key: `write:${block.id}`, shortcut: hints.comment }),
      block.status !== 'ok' && block.canPropose && !draft?.code && !entry?.editor &&
        button('Propose code', () => openCode(block), {
          key: `propose:${block.id}`, shortcut: hints.propose, title: PROPOSE,
        }),
      block.status !== 'ok' && block.revert !== null &&
        button(block.revert, () => post({ type: 'revert', blockId: block.id }), {
          key: `revert:${block.id}`, shortcut: hints.revert,
          title: `${REVERTS[block.change]} The block is then done. You can undo it.`,
        }),
      block.status !== 'ok' && block.edited && block.edited.before !== null &&
        button('Undo my edit', () => post({ type: 'withdraw', blockId: block.id }), { key: `withdraw:${block.id}` }),
      h('span', { class: 'space' }),
      block.canOpen && !entry?.editor && button('Open in editor', () => post({ type: 'open', blockId: block.id }), {
        key: `open:${block.id}`, shortcut: hints.open, class: 'link',
      }),
    ),
  );
  return card;
}

// --- New and rewritten files ---

/** The part the shortcuts are about: the one last clicked, or the first in sight. */
function currentPart(parts: readonly BlockView[]): BlockView {
  const shown = parts.filter((part) => !isFolded(part));
  return shown.find(({ id }) => id === activeId) ?? shown[0] ?? parts[0]!;
}

function pieceStatus(parts: readonly BlockView[]): Status {
  return (['needs_review', 'draft', 'sent'] as const).find((status) => parts.some((part) => part.status === status)) ?? 'ok';
}

/** What can be written about a block of the file. Its shortcuts are shown only on the active one. */
function partButtons(part: BlockView): HTMLElement[] {
  const { id } = part;
  const entry = entries.get(id);
  if (part.status === 'ok' || inOld()) return [];
  return [
    !entry && button(commentOn(part), () => openComment(part), { key: `write:${id}`, shortcut: hints.comment }),
    part.canPropose && !draftOf(part)?.code && !entry?.editor && button('Propose code', () => openCode(part), {
      key: `propose:${id}`, shortcut: hints.propose, title: PROPOSE,
    }),
    part.edited && part.edited.before !== null &&
      button('Undo my edit', () => post({ type: 'withdraw', blockId: id }), { key: `unedit:${id}` }),
  ].filter((item) => item instanceof HTMLElement);
}

/** One row for the whole file. What is about a block is on the block itself. */
function pieceActions(parts: readonly BlockView[]): HTMLElement {
  const part = currentPart(parts);
  const { id } = part;
  const open = parts.filter(({ status }) => status !== 'ok');
  const unread = open.some(({ status }) => status === 'needs_review');
  const rest = unread && open.some(({ status }) => status !== 'needs_review');
  const revert = parts.find((other) => other.revert !== null)?.revert;
  const onlyDrafts = parts.length > 1 && open.length > 0 && !open.some(({ status }) => status !== 'draft');
  return h('div', { class: 'row actions sticky' },
    open.length === 0
      ? button('Undo Ok', () => post({ type: 'withdraw', blockId: id }), { key: 'withdraw:file' })
      : !onlyDrafts && button(rest ? 'Ok the rest' : 'Ok file', () => post({ type: 'approve', blockId: id }), {
        key: 'ok:file', shortcut: hints.ok, class: 'primary',
        title: rest ? 'The blocks without a comment are fine; those with one stay open' : 'I read the file and it is fine; go to the next one',
      }),
    ...(parts.length === 1 ? partButtons(part) : []),
    h('span', { class: 'space' }),
    open.length > 0 && revert &&
      button(revert, () => post({ type: 'revert', blockId: id }), {
        key: 'revert:file', shortcut: hints.revert, class: 'link', title: state?.file?.onePiece === 'rewritten' ? 'Puts the old version of the file back. You can undo it.' : 'Takes the new file out of the project. You can undo it.',
      }),
    part.canOpen && !entries.get(id)?.editor && button('Open in editor', () => post({ type: 'open', blockId: id }), {
      key: 'open:file', shortcut: hints.open, class: 'link',
    }));
}

/** The actions of the active block and of the one under the mouse stay in sight while a long one is read. */
function placeTools(): void {
  const top = app.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  for (const tools of app.querySelectorAll<HTMLElement>('.file-part:is(.active, :hover) > .part-tools')) {
    const row = tools.firstElementChild as HTMLElement;
    const { top: start, height } = tools.parentElement!.getBoundingClientRect();
    row.style.transform = `translateY(${Math.max(0, Math.min(top - start, height - row.offsetHeight - 6))}px)`;
  }
}
window.addEventListener('scroll', placeTools, { passive: true });
window.addEventListener('scroll', () => leaveUnseen(), { passive: true });
window.addEventListener('resize', placeTools);

/** What belongs to one part and is not its code: what was asked, and what is being written. */
function partNotes(part: BlockView, onLines: readonly HTMLElement[]): HTMLElement | null {
  const entry = entryFor(part);
  const draft = draftOf(part);
  const notes: (Node | false | null | undefined)[] = [
    ...onLines,
    ...part.threads.filter((thread) => thread.state === 'sent' && !thread.onLines).map((thread) => history(thread, part)),
    part.edited && part.edited.before !== null && h('section', { class: 'history' },
      h('details', { key: `edited:${part.id}` }, h('summary', {}, 'The code before your edit'),
        part.edited.before === '' ? h('p', { class: 'note' }, 'There was no code here.') : plainCode(part.edited.before))),
    ...(inOld() ? [draft && shownDraft(draft)] : [
      draft?.changed && changedWarning(draft),
      entry && composer(part, entry),
      cancelled.has(part.id) && droppedVersion(part),
    ]),
  ].filter(Boolean);
  if (notes.length === 0) return null;
  const element = h('div', { class: `notes ${part.status}`, attributes: { 'aria-label': `About ${part.title}` } }, ...notes);
  element.addEventListener('focusin', () => setActive(part.id));
  element.addEventListener('mousedown', () => setActive(part.id));
  return element;
}

function partCode(part: BlockView, isOnly: boolean): { element: HTMLElement; notes: HTMLElement | null } {
  // A new file has no old version to compare with, so it reads as code.
  const view = state?.file?.onePiece === 'rewritten' ? state.view : 'new';
  const { id } = part;
  const active = id === activeId;
  const actions = [part.status === 'ok' && h('span', { class: 'quiet' }, 'Ok'), ...partButtons(part)].filter((item) => item !== false);
  const tools = !isOnly && actions.length > 0 && h('div', { class: 'part-tools' }, h('div', { class: 'row', title: part.title }, ...actions));
  const code = codeOf(part, view);
  const rest = placeNotes(part, code);
  const element = h('section', {
    class: `file-part ${part.status}${active ? ' active' : ''}${isOnly ? ' only' : ''}`,
    attributes: { 'data-block': id, 'aria-label': `${part.title}, ${STATUS[part.status]}` },
  },
  tools,
  newsRow(part),
  part.note && h('p', { class: 'note' }, part.note),
  code);
  element.addEventListener('focusin', () => setActive(id));
  element.addEventListener('mousedown', () => setActive(id));
  element.addEventListener('mouseenter', placeTools);
  return { element, notes: partNotes(part, rest) };
}

/** A new or rewritten file, read from top to bottom, with the comments between its parts. */
function pieceCard(parts: readonly BlockView[]): HTMLElement {
  const status = pieceStatus(parts);
  const shown = parts.filter((part) => !isFolded(part));
  const settled = parts.filter((part) => part.status === 'ok');
  const partial = status !== 'ok' && settled.length > 0;
  const [added, removed] = [parts.reduce((sum, part) => sum + part.added, 0), parts.reduce((sum, part) => sum + part.removed, 0)];
  const isNew = state?.file?.onePiece !== 'rewritten';
  const name = isNew ? 'New file' : 'Rewritten file';
  const toggle = () => {
    folds.set(PARTS, !(folds.get(PARTS) ?? openedDone));
    render();
  };
  const label = [
    h('span', { class: 'title' }, name),
    !isNew && added > 0 && h('span', { class: 'plus' }, `+${added}`),
    !isNew && removed > 0 && h('span', { class: 'minus' }, `−${removed}`),
    h('span', { class: 'quiet' }, [
      isNew && `${added} ${added === 1 ? 'line' : 'lines'}`,
      partial ? `${parts.length - settled.length} of ${parts.length} blocks left` : parts.length > 1 && `${parts.length} blocks`,
    ].filter(Boolean).join(' · ')),
    h('span', { class: 'space' }),
    status !== 'needs_review' && h('span', { class: 'quiet' }, STATUS[status]),
  ];
  const card = h('article', {
    class: `block piece ${isNew ? 'new' : 'rewritten'} ${status}${activeId === null || parts.some(({ id }) => id === activeId) ? ' active' : ''}`,
    attributes: { 'aria-label': `${name}, ${STATUS[status]}` },
  }, status === 'ok'
    ? h('button', { class: 'head', key: 'head:file', attributes: { type: 'button', 'aria-expanded': String(shown.length > 0) }, onClick: toggle }, ...label)
    : h('div', { class: 'head row', attributes: { tabindex: '-1' } }, ...label));
  card.addEventListener('mousedown', () => setActive(currentPart(parts).id));
  if (partial) {
    const open = settled.some((part) => !isFolded(part));
    card.append(h('button', { class: 'settled', key: 'settled', attributes: { type: 'button', 'aria-expanded': String(open) }, onClick: toggle },
      `✓ ${settled.length} ${settled.length === 1 ? 'block' : 'blocks'} Ok`, h('span', { class: 'quiet' }, open ? 'Hide' : 'Show')));
  }

  let run: HTMLElement | null = null;
  let last = -1;
  // Lines left out of a very long file are not unchanged ones.
  const endOf = (part: BlockView) => (part.lines.at(-1)?.kind === 'gap' ? Infinity
    : part.firstLine + part.lines.filter((line) => line.kind !== 'removed').length);
  for (const part of shown) {
    const index = parts.indexOf(part);
    if (!run || index !== last + 1) {
      if (run) card.append(h('div', { class: 'skipped', attributes: { role: 'separator', 'aria-label': 'Blocks that are Ok' } }, '⋯'));
      run = null;
    } else if (!isNew && part.firstLine > endOf(parts[last]!) && parts[last]!.lines.length > 0) {
      const count = part.firstLine - endOf(parts[last]!);
      card.append(h('div', { class: 'skipped' }, `${count} unchanged ${count === 1 ? 'line' : 'lines'}`));
      run = null;
    }
    // The code of neighbours scrolls sideways as one.
    if (!run) card.append(run = h('div', { class: 'run scroll', key: `run:${part.id}` }));
    const { element, notes } = partCode(part, parts.length === 1);
    run.append(element);
    last = index;
    if (notes) {
      card.append(notes);
      // After the notes the code goes on in a box of its own, without a gap.
      if (shown.includes(parts[index + 1]!)) card.append(run = h('div', { class: 'run scroll', key: `run:${parts[index + 1]!.id}` }));
    }
  }
  if (shown.length > 0 && !inOld()) card.append(pieceActions(parts));
  return card;
}

// --- How the code is shown ---

const VIEWS: Record<CodeView, readonly [label: string, title: string]> = {
  changes: ['Changes', 'Deleted and added lines, one below the other'],
  sideBySide: ['Side by side', 'The old code on the left, the new code on the right'],
  new: ['New', 'Only the code as it is after the change'],
  old: ['Old', 'Only the code as it was before the change'],
};

function preview(file: FileView): HTMLElement {
  return mediaPreview(file, state!.view, (path, version) => post({ type: 'media', path, version }));
}

/** One version alone looks the same in every view. */
function hasViews({ blocks, media, onePiece }: FileView): boolean {
  return (media?.old && media.new) || onePiece !== 'new' && blocks.some((block) => block.lines.length > 0);
}

/** Text and tables can be shown the way they are meant to be seen, in every view. */
function hasPreview(file: FileView): boolean {
  return file.blocks.some((block) => block.preview);
}

/** Whether only the old code is in sight. What is decided is about the code of now, so there it can only be read. */
function inOld(): boolean {
  return state?.view === 'old' && state.file !== null && hasViews(state.file);
}

/** The view to go back to from the old code. */
let reviewView: ReviewView = 'changes';
let refused: ReturnType<typeof setTimeout> | undefined;

/** Lights up the reason why a shortcut did nothing. */
function refuse(): void {
  clearTimeout(refused);
  refused = setTimeout(() => {
    refused = undefined;
    if (inOld()) render();
  }, 5000);
  render();
}

function oldNote(): HTMLElement {
  return h('div', { class: `row old-note${refused ? ' refused' : ''}`, attributes: { role: 'status' } },
    h('span', {}, 'This is the old code, only for reading. You can only comment on the current code.'),
    button('Back to current code', () => {
      const view = reviewView;
      show(view, state!.preview);
      focusKey(`view:${view}`);
    }, { key: 'leave-old', class: 'link' }));
}

function followingView(view: CodeView): CodeView {
  return CODE_VIEWS[(CODE_VIEWS.indexOf(view) + 1) % CODE_VIEWS.length]!;
}

function show(view: CodeView, preview: boolean): void {
  if (!state || (state.view === view && state.preview === preview)) return;
  // What is being read stays where it is, even when the blocks above change their height.
  const top = app.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  const seen = [...app.querySelectorAll<HTMLElement>('[data-block]')].find((card) => card.getBoundingClientRect().bottom > top + 40);
  const place = seen?.getBoundingClientRect().top ?? 0;
  if (view === 'old' && state.view !== 'old') reviewView = state.view;
  clearTimeout(refused);
  refused = undefined;
  if (view !== state.view) post({ type: 'view', view });
  if (preview !== state.preview) post({ type: 'preview', on: preview });
  state = { ...state, view, preview };
  rendered = visible(state);
  render();
  const card = cardOf(seen?.dataset['block'] ?? null);
  if (card) window.scrollBy(0, card.getBoundingClientRect().top - place);
}

function viewSelector({ view: current, preview }: PanelState): HTMLElement {
  const next = followingView(current);
  return h('div', { class: 'views', attributes: { role: 'group', 'aria-label': 'How to show the code' } },
    ...CODE_VIEWS.map((view) => button(VIEWS[view][0], () => show(view, preview), {
      key: `view:${view}`, class: 'view', pressed: view === current,
      title: withKey(VIEWS[view][1], view === next ? hints.view : undefined),
    })),
    // Takes the place of the others when there is no room for them.
    button(`${VIEWS[current][0]} ⇄`, () => show(next, preview), {
      key: 'next-view', class: 'view compact', title: withKey(`Show: ${VIEWS[next][0]}`, hints.view),
    }));
}

/** A box to tick, next to the views it applies to. */
function previewSwitch({ view, preview }: PanelState): HTMLElement {
  const element = button('Preview', () => show(view, !preview), {
    key: 'preview', class: 'tool check', title: withKey('Formatted text and tables instead of the source, in every view', hints.preview),
  });
  element.setAttribute('role', 'checkbox');
  element.setAttribute('aria-checked', String(preview));
  return element;
}

// --- Page ---

function withKey(text: string, key: string | undefined): string {
  return key ? `${text} (${key})` : text;
}

function clearFilter(key: string): HTMLButtonElement {
  return button('Show all files', () => post({ type: 'clearFilter' }), { key });
}

function header(current: PanelState, file: FileView | null): HTMLElement {
  const slash = file ? file.path.lastIndexOf('/') : -1;
  const bar = h('div', { class: 'bar' });
  bar.style.width = `${current.total > 0 ? (100 * current.done) / current.total : 0}%`;
  const count = `${current.done} of ${current.total} Ok`;
  const toReview = current.withOk ? '' : ' to review';
  const where = file && [
    current.fileIndex < 0 ? 'Hidden by the filter' : current.fileCount > 1 && `File ${current.fileIndex + 1} of ${current.fileCount}`,
    slash > 0 && file.path.slice(0, slash),
    file.note,
  ].filter(Boolean).join(' · ');
  return h(
    'header',
    {},
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'pager' },
        button('', () => post({ type: 'previousFile' }), {
          key: 'previous', class: 'chevron back', title: withKey(`Previous file${toReview}`, hints.previousFile), disabled: !current.hasPrevious,
        }),
        button('', () => post({ type: 'nextFile' }), {
          key: 'next', class: 'chevron', title: withKey(`Next file${toReview}`, hints.nextFile), disabled: current.nextFile === null,
        })),
      h('div', { class: 'titles' },
        file && h('h1', { title: file.path }, file.path.slice(slash + 1)),
        where && h('p', { class: 'quiet', title: where }, where)),
      file && hasPreview(file) && previewSwitch(current),
      file && hasViews(file) && viewSelector(current),
      file && (file.canComment || fileDraft(file)) && button('Comment on file', openFileComment, {
        key: 'write-file', shortcut: hints.commentFile, class: 'tool', disabled: inOld(),
      }),
      button(current.scope, () => post({ type: 'scope' }), { key: 'scope', class: 'tool menu', title: 'Change where the review starts from' }),
    ),
    inOld() && oldNote(),
    current.total > 0 && h(
      'div',
      { class: 'progress', attributes: {
        role: 'progressbar', 'aria-label': 'Blocks and whole files that are Ok', 'aria-valuetext': count,
        'aria-valuemin': '0', 'aria-valuemax': String(current.total), 'aria-valuenow': String(current.done),
      } },
      bar,
    ),
  );
}

function footer(current: PanelState): HTMLElement {
  const { drafts } = current;
  return h(
    'footer',
    { class: 'row' },
    h('span', { class: 'count', title: 'Blocks that are Ok. A new or rewritten file counts as one.' }, `${current.done} of ${current.total} Ok`),
    h('span', { class: 'quiet keys' },
      hints.previous && h('kbd', {}, hints.previous), hints.next && h('kbd', {}, hints.next),
      ' previous and next block'),
    button('Undo', () => press('undo'), {
      key: 'undo', class: 'link', shortcut: hints.undo, title: 'Takes back your last decision, wherever it was', disabled: inOld(),
    }),
    h('span', { class: 'space' }),
    button(
      drafts === 0 ? 'Review and send' : `Review and send ${drafts === 1 ? '1 draft' : `${drafts} drafts`}`,
      () => post({ type: 'recap' }),
      {
        key: 'send', class: 'primary', shortcut: hints.recap, disabled: drafts === 0,
        title: drafts === 0 ? 'No drafts yet' : 'Shows the message for the agent before it is copied',
      },
    ),
  );
}

function message(title: string, text: string, action?: HTMLElement): HTMLElement {
  return h('div', { class: 'message' }, h('h2', {}, title), h('p', {}, text), action);
}

function body(current: PanelState): HTMLElement {
  const { file } = current;
  const main = h('main');
  if (current.error) main.append(h('div', { class: 'warning', attributes: { role: 'alert' } }, current.error));
  const { filter } = current;
  if (!file && filter) {
    main.append(message(`No files in ${filter.label}`, `The filter hides the others${filter.hidden ? `, with ${filter.hidden} not Ok yet` : ''}.`, clearFilter('empty-filter')));
    return main;
  }
  if (!file) {
    main.append(message(
      'Nothing to review',
      'When code in the project changes, the blocks show up here on their own.',
      button('Review recent commits', () => post({ type: 'scope' }), { key: 'empty-scope' }),
    ));
    return main;
  }
  if (current.finished) {
    main.append(h('div', { class: 'finished', attributes: { role: 'status' } }, current.finished));
  } else if (filter && filter.left === 0) {
    main.append(h('div', { class: 'finished row', attributes: { role: 'status' } },
      `✓ Everything in ${filter.label} is Ok.`,
      h('span', { class: 'quiet' }, `The filter hides ${filter.hidden} not Ok yet.`), clearFilter('done-filter')));
  }
  const about = fileCard(file);
  if (about) main.append(about);
  if (file.loose.length > 0) {
    main.append(...file.loose.map(loose));
  }
  if (file.media && !file.whole) {
    main.append(h('section', { class: 'block', attributes: { 'aria-label': 'Preview' } },
      h('div', { class: 'head' }, h('span', { class: 'title' }, 'Preview')), preview(file)));
  }
  const parts = partsOf(file);
  if (parts.length > 0) main.append(pieceCard(parts));
  const present = file.blocks.filter((block) => !block.reverted);
  main.append(...file.blocks.filter((block) => !parts.includes(block)).map((block) =>
    blockCard(block, block.reverted || file.whole ? '' : `${present.indexOf(block) + 1}/${present.length}`)));
  if (current.nextFile !== null) main.append(nextFile(current.nextFile));
  return main;
}

/** After the last block, the way on. */
function nextFile(path: string): HTMLElement {
  return h('div', { class: 'row onward' },
    button(`Next file: ${path.slice(path.lastIndexOf('/') + 1)}`, () => post({ type: 'nextFile' }), {
      key: 'onward', shortcut: hints.nextFile, title: path,
    }));
}

function cardOf(id: string | null): HTMLElement | null {
  if (id === null) return null;
  return app.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`) ??
    // Its parts are folded.
    (partsOf(state?.file).some((part) => part.id === id) ? app.querySelector<HTMLElement>('.piece') : null);
}

/** Rebuilds the page and puts the focus, the selection and the scroll back. */
function render(): void {
  if (!state) return;
  const anchor = activeId ?? cardsInSight()[0]?.dataset['block'] ?? null;
  const offset = cardOf(anchor)?.getBoundingClientRect().top;
  const editors = [...entries.values()].flatMap(({ editor }) =>
    (editor ? [{ editor, focused: editor.focused, scroll: editor.scroll }] : []));
  swap(app, header(state, state.file), body(state), footer(state));
  for (const { editor, focused, scroll } of editors) editor.settle(scroll, focused);
  const card = cardOf(anchor);
  if (offset !== undefined && card) window.scrollBy(0, card.getBoundingClientRect().top - offset);
  placeTools();
  chooser.paint(hints.comment);
}

/** Tells the extension which block is being read, for the list on the side. */
function announce(): void {
  if (activeId === null || activeId === announcedId) return;
  announcedId = activeId;
  post({ type: 'active', blockId: activeId });
}

function setActive(id: string): void {
  if (activeId === id) return;
  chooser.keepIn(id);
  const before = cardOf(activeId);
  activeId = id;
  const card = cardOf(id);
  before?.classList.remove('active');
  before?.removeAttribute('aria-current');
  before?.closest('.piece')?.classList.remove('active');
  card?.classList.add('active');
  card?.setAttribute('aria-current', 'true');
  const piece = card?.closest('.piece');
  piece?.classList.add('active');
  piece?.querySelector(':scope > .actions')?.replaceWith(pieceActions(partsOf(state?.file)));
  placeTools();
  announce();
}

/** The part of the window between the two bars. */
function readingArea(): { top: number; bottom: number } {
  return {
    top: app.querySelector('header')?.getBoundingClientRect().bottom ?? 0,
    bottom: app.querySelector('footer')?.getBoundingClientRect().top ?? window.innerHeight,
  };
}

/** Cards count as seen from a couple of lines on. */
function isInSight(card: HTMLElement): boolean {
  const { top, bottom } = readingArea();
  const box = card.getBoundingClientRect();
  return Math.min(box.bottom, bottom) - Math.max(box.top, top) >= Math.min(box.height, 24);
}

function cardsInSight(): HTMLElement[] {
  return [...app.querySelectorAll<HTMLElement>('main [data-block]')].filter(isInSight);
}

/** Shortcuts are never about something out of sight: the user chooses again. Only what is being written stays chosen. */
function leaveUnseen(): void {
  const card = cardOf(activeId);
  if (!card || isInSight(card)) return;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && card.contains(focused)) {
    if (focused instanceof HTMLTextAreaElement || focused.closest('.cm-editor')) return;
    focused.blur();
  }
  activeId = null;
  announcedId = null;
  chooser.clear();
  card.classList.remove('active');
  card.removeAttribute('aria-current');
}

function goTo(id: string): void {
  setActive(id);
  const card = cardOf(id);
  // A new file starts with its name, not with its first line.
  if (card && partsOf(state?.file)[0]?.id === id) bringToTop(card.closest<HTMLElement>('.piece')!);
  // From one block of a new file to the next, the page moves only as much as it takes.
  else if (card?.classList.contains('file-part')) bringIntoView(card);
  else if (card) bringToTop(card);
  // The code gets the focus, so that the arrows scroll it.
  (card?.querySelector<HTMLElement>('.diff, .prose') ?? card?.querySelector<HTMLElement>('.head'))?.focus({ preventScroll: true });
}

const chooser = new LineChooser(app, {
  // What is Ok, or only for reading, has no lines to choose.
  blocks: () => (inOld() ? [] : state?.file?.blocks ?? []),
  open: commentOnLines,
  activate: setActive,
  isPrimary: () => state?.file?.onePiece !== null,
});

/** Goes to a block the user asked for, with its code in sight. */
function read(id: string): void {
  const block = state?.file?.blocks.find((candidate) => candidate.id === id);
  if (block && isFolded(block)) {
    if (partsOf(state?.file).includes(block)) folds.set(PARTS, true);
    else folds.set(id, false);
    render();
  }
  goTo(id);
}

/** With no active block, the one to start from: in sight if there is one, or else the first on the way. */
function firstStop(by: 1 | -1): BlockView | undefined {
  const { top, bottom } = readingArea();
  const stops = (state?.file?.blocks ?? []).filter((block) => state?.withOk || block.status !== 'ok').flatMap((block) => {
    const card = cardOf(block.id);
    return card ? [{ block, card, box: card.getBoundingClientRect() }] : [];
  });
  const seen = stops.filter(({ card }) => isInSight(card));
  const found = seen.find(({ box }) => box.top >= top) ?? seen[0] ??
    (by === 1 ? stops.find(({ box }) => box.top >= bottom) : stops.findLast(({ box }) => box.bottom <= top));
  return found?.block;
}

function step(by: 1 | -1): void {
  if (activeId === null) {
    const start = firstStop(by);
    return start ? read(start.id) : post({ type: by === 1 ? 'nextFile' : 'previousFile' });
  }
  if (by === 1 && state?.hasAnswers) return post({ type: 'nextAnswer' });
  const blocks = state?.file?.blocks ?? [];
  const index = blocks.findIndex((block) => block.id === activeId);
  const others = by === 1 ? blocks.slice(index + 1) : blocks.slice(0, Math.max(index, 0)).reverse();
  const target = others.find((block) => state?.withOk || block.status !== 'ok');
  if (target) read(target.id);
  else post({ type: by === 1 ? 'nextFile' : 'previousFile' });
}

/** Everything visible except the text in open editors, which is already on screen. */
function visible(next: PanelState): string {
  const writing = [...entries.values()].some(({ editor }) => editor);
  return JSON.stringify(next, (name, value: unknown) => {
    if (name !== 'threads' && name !== 'comments') return value;
    return (value as ThreadView[]).map((thread) =>
      thread.state === 'draft' ? { ...thread, comment: '', ...(writing && { code: null, text: null, outside: [] }) } : thread,
    );
  });
}

window.addEventListener('message', (event: MessageEvent<ToPanel>) => {
  const { data } = event;
  if (data.type === 'hints') {
    ({ hints } = data);
    render();
    return;
  }
  if (data.type === 'key') {
    press(data.action);
    return;
  }
  if (data.type === 'commentFile') {
    openFileComment();
    return;
  }
  if (data.type === 'focus') {
    read(data.blockId);
    const note = data.threadId === undefined ? null : app.querySelector<HTMLElement>(`[data-thread="${CSS.escape(data.threadId)}"]`);
    if (note) bringIntoView(note);
    return;
  }
  if (data.type === 'write') {
    const block = state?.file?.blocks.find(({ id }) => id === data.blockId);
    if (block) openCode(block);
    return;
  }
  if (data.type === 'around') {
    entries.get(data.blockId)?.editor?.widen(data.around);
    return;
  }
  if (data.type === 'media') {
    void receiveMedia(data).then(render);
    return;
  }
  if (data.type === 'colors') {
    entries.get(data.blockId)?.editor?.paint(data.code, data.lines);
    return;
  }
  // A block that has just changed can still be found by what was written about it.
  flush();
  const texts = () => JSON.stringify([fileEntry?.comment, ...[...lineEntries].map(([id, { comment }]) => [id, comment]), ...[...entries.values()].map(({ comment }) => comment)]);
  const typed = texts();
  carryEntries(data.state);
  carryLineEntries(data.state);
  carryFileEntry(data.state.file);
  const next = visible(data.state);
  const changedFile = data.state.file?.path !== state?.file?.path;
  const before = changedFile ? [] : (state?.file?.blocks ?? []);
  state = data.state;
  const blocks = state.file?.blocks ?? [];
  if (changedFile) {
    openedDone = blocks.every((block) => block.status === 'ok');
    folds.clear();
    wholes.clear();
  }
  // A block that changed: stay with its new version, or at least nearby.
  const successor = (id: string | null): string | null => {
    // A draft that has just lost its block goes on without one.
    const drafted = before.find((block) => block.id === id)?.threads ?? [];
    const loose = state?.file?.loose.find((thread) => thread.id === id || drafted.some((other) => other.id === thread.id));
    if (loose) return loose.id;
    const index = before.findIndex((block) => block.id === id);
    const named = blocks.filter((block) => block.title === before[index]?.title);
    // The id alone may now be of another block, with the same change.
    const next =
      named.find((block) => block.id === id) ??
      named[0] ??
      blocks.find((block) => block.id === id) ??
      blocks[Math.min(Math.max(index, 0), blocks.length - 1)];
    return next?.id ?? null;
  };
  // Nothing was chosen, and an update does not choose either.
  if (activeId !== null || before.length === 0) activeId = successor(activeId);
  const parts = partsOf(state.file);
  // What has just become Ok folds away; the shortcuts go on with what is left.
  if (parts.some(({ id }) => id === activeId)) activeId = currentPart(parts).id;
  announce();
  if (next === rendered && typed === texts()) return;
  rendered = next;
  const reading = activeId;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.['key'];
  render();
  if (reading && activeId !== reading) {
    // The focus went to another block with the same change; bring it back.
    setActive(reading);
    const key = `${focused?.split(':')[0]}:${reading}`;
    if (app.querySelector(`[data-key="${CSS.escape(key)}"]`)) focusKey(key);
    else goTo(reading);
  }
  if (changedFile) window.scrollTo(0, 0);
});

document.addEventListener('keydown', (event) => {
  // A line break would get into the code before the shortcut closes the editor.
  if (event.key === 'Enter' && event.altKey) event.preventDefault();
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target instanceof HTMLTextAreaElement) {
    // It is saved already; this only goes back to reading.
    event.preventDefault();
    if (event.target.dataset['key']?.startsWith('line:')) readCode();
    else if (activeId) goTo(activeId);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = event.target as HTMLElement;
  if (target instanceof HTMLTextAreaElement) {
    if (event.key === 'Escape' && target.dataset['key'] === 'comment-file') {
      event.preventDefault();
      if (fileEntry?.comment === '') closeFileComment();
      if (activeId) goTo(activeId);
      else target.blur();
      return;
    }
    const line = target.dataset['key']?.startsWith('line:') ? target.dataset['key'].slice('line:'.length) : null;
    if (event.key === 'Escape' && line !== null) {
      event.preventDefault();
      if (lineEntries.get(line)?.comment === '') closeLineComment(line);
      else readCode();
      return;
    }
    if (event.key === 'Escape' && activeId) {
      event.preventDefault();
      const block = state?.file?.blocks.find((candidate) => candidate.id === activeId);
      const entry = block && entries.get(block.id);
      // An editor left without text would only take up space.
      if (block && entry && !draftOf(block) && entry.comment === '') {
        forget(block.id);
        render();
      }
      goTo(activeId);
    }
  }
});

function activeBlock(): BlockView | undefined {
  return state?.file?.blocks.find((candidate) => candidate.id === activeId);
}

/** What can also be done while the old code is in sight. */
const READING: ReadonlySet<KeyAction> = new Set(['previous', 'next', 'previousFile', 'nextFile', 'view', 'preview', 'recap']);

/** What needs an active block. */
const ABOUT_BLOCK: ReadonlySet<KeyAction> = new Set(['ok', 'comment', 'propose', 'revert', 'open', 'deleteDraft', 'write']);

/** What closes a block, and so is never done to one that is out of sight. */
const CLOSING: ReadonlySet<KeyAction> = new Set(['ok', 'revert']);

/** Runs a shortcut. VS Code has matched the keys, the same ones as in the editor. */
function press(action: KeyAction): void {
  if (isHeld() && action !== 'previous' && action !== 'next') return;
  flush();
  leaveUnseen();
  const card = cardOf(activeId);
  // Something is being written further away: show it before it is closed.
  if (activeId && card && !isInSight(card) && CLOSING.has(action) && !inOld()) return goTo(activeId);
  const parts = partsOf(state?.file);
  // Ok and Revert are about all of a new file, whichever block is active.
  const block = activeBlock() ?? (activeId === null && parts.length > 0 && CLOSING.has(action) ? currentPart(parts) : undefined);
  const entry = block && entries.get(block.id);
  const open = block !== undefined && block.status !== 'ok';
  const comment = state?.file?.loose.find((thread) => thread.id === activeId);
  if (comment) {
    if (action === 'open' && comment.where?.canOpen) return post({ type: 'goToCode', threadId: comment.id });
    if (action === 'deleteDraft' && comment.state === 'draft') return post({ type: 'discard', threadId: comment.id });
    if (action === 'comment' && comment.state === 'draft') return void focusKey(`loose:${comment.id}`);
  }
  if (inOld() && !READING.has(action)) return refuse();
  if (activeId === null && !block && ABOUT_BLOCK.has(action) && !(document.activeElement instanceof HTMLTextAreaElement)) return post({ type: 'nothingActive' });
  switch (action) {
    case 'previous': return step(-1);
    case 'next': return step(1);
    case 'previousFile':
    case 'nextFile': return post({ type: action });
    case 'commentFile': return openFileComment();
    case 'view': return state?.file && hasViews(state.file) ? show(followingView(state.view), state.preview) : undefined;
    case 'preview': return state?.file && hasPreview(state.file) ? show(state.view, !state.preview) : undefined;
    case 'recap':
      if ((state?.drafts ?? 0) > 0) post({ type: 'recap' });
      return;
    case 'undo':
      if (!entry?.editor) undoLast();
      return;
    case 'deleteDraft': {
      // In the comment on the whole file, the key is about that one.
      const key = (document.activeElement as HTMLElement | null)?.dataset?.['key'];
      if (key?.startsWith('line:')) return closeLineComment(key.slice('line:'.length));
      const whole = key === 'comment-file';
      const about = whole && state?.file ? fileDraft(state.file) : undefined;
      if (about) post({ type: 'discard', threadId: about.id });
      else if (!whole && block && !entry?.editor && draftOf(block)) discardDraft(block);
      return;
    }
    case 'ok':
      if (open) post({ type: 'approve', blockId: block.id });
      return;
    case 'comment': {
      const chosen = chooser.current();
      if (chosen) commentOnLines(chosen.block, chosen.lines);
      else if (block) openComment(block);
      return;
    }
    case 'propose':
      if (block) openCode(block);
      return;
    case 'revert':
      if (open && block.revert !== null) post({ type: 'revert', blockId: block.id });
      return;
    case 'open':
      if (block && entry?.editor) continueCode(block, entry);
      else if (block?.canOpen) post({ type: 'open', blockId: block.id });
      return;
    case 'done':
      if (block && entry?.editor) finishCode(block, entry);
      return;
    case 'cancel':
      if (block && entry?.editor) cancelCode(block, entry);
      return;
    case 'write': {
      if (block && entry?.editor) return writeCode(block, entry);
      // The same as the button, which is off when the code has changed.
      const draft = open ? draftOf(block) : undefined;
      if (draft?.code && !draft.changed) post({ type: 'apply', threadId: draft.id });
    }
  }
}

reportFocus((on) => post({ type: 'focused', on }));
post({ type: 'ready' });
