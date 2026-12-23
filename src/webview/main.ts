import type {
  BlockView, FileView, PanelState, Status, ThreadView, ToExtension, ToPanel,
} from '../shared/protocol.ts';
import { codeLine, plainCode, proposedCode } from './code.ts';
import { button, focusKey, h, swap, textarea } from './dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: ToExtension): void };

const vscode = acquireVsCodeApi();
const post = (message: ToExtension): void => vscode.postMessage(message);

/** What is being written. It is newer than what the extension has saved. */
interface Entry {
  threadId: string | null;
  comment: string;
  /** The draft as last received, to notice when it is edited elsewhere. */
  received?: string;
}

const STATUS: Record<Status, string> = {
  needs_review: 'To review', draft: 'To send', sent: 'Sent', ok: 'OK',
};

const app = document.getElementById('app')!;
const entries = new Map<string, Entry>();
/** The comment being written about the whole file. */
let fileEntry: { path: string; threadId: string | null; comment: string } | null = null;
const unfolded = new Set<string>();
const knownThreads = new Set<string>();
let state: PanelState | null = null;
let activeId: string | null = null;
let announcedId: string | null = null;
let rendered = '';

// --- Keeping what is written in step with the list ---

function draftOf(block: BlockView): ThreadView | undefined {
  return block.threads.find((thread) => thread.state === 'draft');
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
  if (next.file?.path !== state?.file?.path) entries.clear();
  for (const [blockId, entry] of [...entries]) {
    const here = drafts.find(({ block }) => block.id === blockId);
    if (here) {
      const { id, comment: received } = here.thread;
      entry.threadId = id;
      const typing = (document.activeElement as HTMLElement | null)?.dataset?.['key']?.endsWith(`:${blockId}`);
      if (entry.received !== undefined && entry.received !== received && !typing) {
        entry.comment = received;
      }
      entry.received = received;
      continue;
    }
    const block = blocks.find((candidate) => candidate.id === blockId);
    if (block) {
      // Sent or discarded meanwhile; an editor opened just now has no draft yet.
      if (entry.threadId || (block.status === 'ok' && entry.comment.trim() === '')) entries.delete(blockId);
      continue;
    }
    entries.delete(blockId);
    const moved = drafts.find(({ thread }) =>
      entry.threadId ? thread.id === entry.threadId : !knownThreads.has(thread.id),
    );
    if (!moved) continue;
    entry.threadId = moved.thread.id;
    entries.set(moved.block.id, entry);
    if (activeId === blockId) activeId = moved.block.id;
    if (entry.comment !== moved.thread.comment) {
      save(moved.block.id, entry);
    }
  }
  for (const { thread } of drafts) knownThreads.add(thread.id);
}

// --- Comments ---

function openFileComment(): void {
  const file = state?.file;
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
  card.append(h('div', { class: 'head' }, h('span', { class: 'title' }, 'Whole file')), ...sent.map(history));
  if (entry) {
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

function history(thread: ThreadView): HTMLElement {
  return h(
    'section',
    { class: 'history', attributes: { 'aria-label': 'Sent comment' } },
    h(
      'div',
      { class: 'history-head' },
      h('strong', {}, 'You asked'),
      h('span', { class: 'quiet' },
        thread.changed ? 'the code has changed since' : thread.own ? 'about code you wrote' : 'the code has not changed yet'),
      h('span', { class: 'space' }),
      button('Send again', () => post({ type: 'resend', threadId: thread.id }), {
        key: `resend:${thread.id}`, class: 'link', title: 'Turns it back into a draft, with the current code',
      }),
      button('Dismiss', () => post({ type: 'discard', threadId: thread.id }), {
        key: `dismiss:${thread.id}`, class: 'link', title: 'Hides the comment without approving the block',
      }),
    ),
    thread.comment && h('p', { class: 'comment' }, thread.comment),
    thread.code !== null && h('details', {}, h('summary', {}, 'The code you proposed'), proposedCode(thread.code)),
    thread.changed && thread.oldCode && h('details', {}, h('summary', {}, 'The code back then'), plainCode(thread.oldCode)),
  );
}

function loose(thread: ThreadView): HTMLElement {
  const draft = thread.state === 'draft';
  return h(
    'section',
    { class: 'history', attributes: { 'aria-label': 'Comment without a block' } },
    h(
      'div',
      { class: 'history-head' },
      h('strong', {}, draft ? 'Draft' : 'You asked'),
      h('span', { class: 'quiet' }, thread.place),
      h('span', { class: 'space' }),
      !draft && button('Send again', () => post({ type: 'resend', threadId: thread.id }), {
        key: `resend:${thread.id}`, class: 'link',
      }),
      button(draft ? 'Delete' : 'Dismiss', () => post({ type: 'discard', threadId: thread.id }), {
        key: `dismiss:${thread.id}`, class: 'link',
      }),
    ),
    thread.comment && h('p', { class: 'comment' }, thread.comment),
    thread.code !== null && h('details', {}, h('summary', {}, 'The code you proposed'), proposedCode(thread.code)),
    h('details', {}, h('summary', {}, 'The code you commented on'), plainCode(thread.oldCode)),
  );
}

function composer(block: BlockView, entry: Entry): HTMLElement {
  const draft = draftOf(block);
  const comment = textarea(`comment:${block.id}`, 'Comment for the agent', entry.comment, (value) => {
    entry.comment = value;
    save(block.id, entry);
  });
  comment.placeholder = 'What should the agent change?';

  const parts: (Node | false)[] = [comment];
  if (draft?.code) {
    const act = (type: 'apply' | 'switchMode' | 'removeCode') => () => post({ type, threadId: draft.id });
    const exact = draft.mode === 'exact';
    parts.push(
      h(
        'div',
        { class: 'row label' },
        'Your code',
        h('span', { class: 'quiet' }, exact ? 'for the agent to use exactly as is' : 'a sketch for the agent to improve'),
        h('span', { class: 'space' }),
        button(exact ? 'Make it a sketch' : 'Use exactly as is', act('switchMode'), { key: `mode:${block.id}`, class: 'link' }),
        button('Remove code', act('removeCode'), { key: `nocode:${block.id}`, class: 'link' }),
      ),
      proposedCode(draft.code),
      draft.outside > 0 && h('p', { class: 'quiet' },
        `Also ${draft.outside} ${draft.outside === 1 ? 'change' : 'changes'} elsewhere in the file.`),
      h(
        'div',
        { class: 'row' },
        button('Edit code', () => post({ type: 'propose', blockId: block.id }), { key: `edit:${block.id}` }),
        button('Write to file', act('apply'), {
          key: `apply:${block.id}`, disabled: draft.changed,
          title: 'Writes your code to the file now, without the agent. A comment stays, about the new code.',
        }),
      ),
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
      button(draft ? 'Delete draft' : 'Close', () => {
        entries.delete(block.id);
        if (draft) post({ type: 'discard', threadId: draft.id });
        else render();
      }, { key: `discard:${block.id}`, class: 'link' }),
    ),
  );
}

// --- Blocks ---

function openComment(block: BlockView): void {
  // What is OK is settled; taking the OK back comes first.
  if (block.status === 'ok') return;
  if (!entryFor(block)) entries.set(block.id, { threadId: null, comment: '' });
  activeId = block.id;
  announce();
  render();
  focusKey(`comment:${block.id}`);
}

function blockCard(block: BlockView, index: number, count: number): HTMLElement {
  const entry = entryFor(block);
  const folded = block.status === 'ok' && !unfolded.has(block.id) && !entry;
  const text = STATUS[block.status];
  const head = h(
    'button',
    {
      class: 'head',
      key: `head:${block.id}`,
      attributes: { type: 'button', 'aria-expanded': String(!folded) },
      onClick: () => {
        activeId = block.id;
        announce();
        if (block.status === 'ok') {
          if (folded) unfolded.add(block.id);
          else unfolded.delete(block.id);
        }
        render();
      },
    },
    h('span', { class: 'quiet position' }, `${index + 1}/${count}`),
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
    attributes: { 'data-block': block.id, 'aria-label': `Block ${index + 1} of ${count}, ${block.title}, ${text}` },
  });
  card.append(head);
  card.addEventListener('focusin', () => setActive(block.id));
  card.addEventListener('mousedown', () => setActive(block.id));
  if (folded) return card;

  const draft = draftOf(block);
  card.append(...block.threads.filter((thread) => thread.state === 'sent').map(history));
  if (block.note) card.append(h('p', { class: 'note' }, block.note));
  if (block.lines.length > 0) {
    card.append(
      h(
        'div',
        { class: 'diff', key: `diff:${block.id}`, attributes: { tabindex: '0', role: 'region', 'aria-label': `Code: ${block.title}` } },
        h('div', { class: 'lines' }, ...block.lines.map(codeLine)),
      ),
    );
  }
  if (block.edited && block.edited.before !== null) {
    card.append(h('section', { class: 'history' },
      h('details', {}, h('summary', {}, 'The code before your edit'),
        block.edited.before === '' ? h('p', { class: 'note' }, 'There was no code here.') : plainCode(block.edited.before))));
  }
  if (draft?.changed) {
    card.append(
      h(
        'div',
        { class: 'warning', attributes: { role: 'status' } },
        h('span', {}, 'The code has changed since you commented.'),
        h('span', { class: 'space' }),
        button('Got it, keep the draft', () => post({ type: 'acknowledge', threadId: draft.id }), {
          key: `ack:${draft.id}`, class: 'link',
        }),
      ),
    );
  }
  if (entry) card.append(composer(block, entry));
  card.append(
    h(
      'div',
      { class: 'row actions' },
      block.status === 'ok'
        ? button(block.edited ? 'Undo' : 'Undo OK', () => post({ type: 'withdraw', blockId: block.id }), { key: `withdraw:${block.id}` })
        : button('OK', () => post({ type: 'approve', blockId: block.id }), {
            key: `ok:${block.id}`, shortcut: 'A', class: 'primary', title: 'I read it and it is fine; go to the next one',
          }),
      block.status !== 'ok' && !entry && button('Comment', () => openComment(block), { key: `write:${block.id}`, shortcut: 'C' }),
      block.status !== 'ok' && block.canPropose && !draft?.code &&
        button('Propose code', () => post({ type: 'propose', blockId: block.id }), {
          key: `propose:${block.id}`, shortcut: 'E', title: 'Write your version in the editor, for the agent or straight to the file',
        }),
      block.status !== 'ok' && block.edited && block.edited.before !== null &&
        button('Undo edit', () => post({ type: 'withdraw', blockId: block.id }), { key: `withdraw:${block.id}` }),
      h('span', { class: 'space' }),
      block.canOpen && button('Open in editor', () => post({ type: 'open', blockId: block.id }), {
        key: `open:${block.id}`, shortcut: 'O', class: 'link',
      }),
    ),
  );
  return card;
}

// --- Page ---

function header(current: PanelState, file: FileView | null): HTMLElement {
  const slash = file ? file.path.lastIndexOf('/') + 1 : 0;
  const bar = h('div', { class: 'bar' });
  bar.style.width = `${current.total > 0 ? (100 * current.done) / current.total : 0}%`;
  const count = `${current.done} of ${current.total} verified`;
  return h(
    'header',
    {},
    h(
      'div',
      { class: 'row' },
      button('‹', () => post({ type: 'previousFile' }), {
        key: 'previous', class: 'icon', title: 'Previous file', disabled: current.fileIndex <= 0,
      }),
      button('›', () => post({ type: 'nextFile' }), {
        key: 'next', class: 'icon', title: 'Next file', disabled: current.fileIndex >= current.fileCount - 1,
      }),
      file && h(
        'h1', { title: file.path },
        h('span', { class: 'folder' }, file.path.slice(0, slash)),
        file.path.slice(slash),
      ),
      file && current.fileCount > 1 && h('span', { class: 'quiet' }, `file ${current.fileIndex + 1}/${current.fileCount}`),
      file?.note && h('span', { class: 'quiet' }, file.note),
      h('span', { class: 'space' }),
      file && (file.canComment || fileDraft(file)) && button('Comment on file', openFileComment, {
        key: 'write-file', shortcut: 'F', class: 'link',
      }),
      button(current.scope, () => post({ type: 'scope' }), { key: 'scope', class: 'link', title: 'Change where the review starts from' }),
    ),
    current.total > 0 && h(
      'div',
      { class: 'progress', attributes: {
        role: 'progressbar', 'aria-label': 'Verified blocks', 'aria-valuetext': count,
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
    h('span', { class: 'count' }, `${current.done} of ${current.total} verified`),
    h('span', { class: 'quiet keys' }, h('kbd', {}, 'J'), h('kbd', {}, 'K'), ' between blocks'),
    h('span', { class: 'space' }),
    button(
      drafts === 0 ? 'Review and send' : `Review and send ${drafts === 1 ? '1 draft' : `${drafts} drafts`}`,
      () => post({ type: 'recap' }),
      {
        key: 'send', class: 'primary', disabled: drafts === 0,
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
  if (!file) {
    main.append(message(
      'Nothing to review',
      'When the agent changes the project, the blocks show up here on their own.',
      button('Review recent commits', () => post({ type: 'scope' }), { key: 'empty-scope' }),
    ));
    return main;
  }
  if (current.total > 0 && current.done === current.total) {
    main.append(h('div', { class: 'finished', attributes: { role: 'status' } }, '✓ Everything is verified.'));
  }
  const about = fileCard(file);
  if (about) main.append(about);
  if (file.loose.length > 0) {
    main.append(
      h('h2', {}, 'Comments without a block'),
      h('p', { class: 'quiet' }, 'The code they were about was rewritten, moved, or is no longer in the list.'),
      ...file.loose.map(loose),
    );
  }
  main.append(...file.blocks.map((block, index) => blockCard(block, index, file.blocks.length)));
  return main;
}

function cardOf(id: string | null): HTMLElement | null {
  return id === null ? null : app.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`);
}

/** Rebuilds the page and puts the focus, the selection and the scroll back. */
function render(): void {
  if (!state) return;
  const offset = cardOf(activeId)?.getBoundingClientRect().top;
  swap(app, header(state, state.file), body(state), footer(state));
  const card = cardOf(activeId);
  if (offset !== undefined && card) window.scrollBy(0, card.getBoundingClientRect().top - offset);
}

/** Tells the extension which block is being read, for the list on the side. */
function announce(): void {
  if (activeId === null || activeId === announcedId) return;
  announcedId = activeId;
  post({ type: 'active', blockId: activeId });
}

function setActive(id: string): void {
  if (activeId === id) return;
  cardOf(activeId)?.classList.remove('active');
  activeId = id;
  cardOf(id)?.classList.add('active');
  announce();
}

function goTo(id: string): void {
  setActive(id);
  const card = cardOf(id);
  card?.scrollIntoView({ block: 'start' });
  // The code gets the focus: arrows scroll it, letters act on the block.
  (card?.querySelector<HTMLElement>('.diff') ?? card?.querySelector<HTMLElement>('.head'))?.focus({ preventScroll: true });
}

function step(by: 1 | -1): void {
  const blocks = state?.file?.blocks ?? [];
  const target = blocks[blocks.findIndex((block) => block.id === activeId) + by];
  if (target) goTo(target.id);
  else post({ type: by === 1 ? 'nextFile' : 'previousFile' });
}

/** Everything visible except the text in open editors, which is already on screen. */
function visible(next: PanelState): string {
  return JSON.stringify(next, (name, value: unknown) => {
    if (name !== 'threads' && name !== 'comments') return value;
    return (value as ThreadView[]).map((thread) =>
      thread.state === 'draft' ? { ...thread, comment: '' } : thread,
    );
  });
}

window.addEventListener('message', (event: MessageEvent<ToPanel>) => {
  const { data } = event;
  if (data.type === 'commentFile') {
    openFileComment();
    return;
  }
  if (data.type === 'focus') {
    goTo(data.blockId);
    return;
  }
  const texts = () => JSON.stringify([fileEntry?.comment, ...[...entries.values()].map(({ comment }) => comment)]);
  const typed = texts();
  carryEntries(data.state);
  carryFileEntry(data.state.file);
  const next = visible(data.state);
  const changedFile = data.state.file?.path !== state?.file?.path;
  const before = changedFile ? [] : (state?.file?.blocks ?? []);
  state = data.state;
  const blocks = state.file?.blocks ?? [];
  // A block that changed: stay with its new version, or at least nearby.
  const successor = (id: string | null): string | null => {
    if (blocks.some((block) => block.id === id)) return id;
    const index = before.findIndex((block) => block.id === id);
    const next =
      blocks.find((block) => block.title === before[index]?.title) ??
      blocks[Math.min(Math.max(index, 0), blocks.length - 1)];
    return next?.id ?? null;
  };
  activeId = successor(activeId);
  announce();
  if (next === rendered && typed === texts()) return;
  rendered = next;
  render();
  if (changedFile) window.scrollTo(0, 0);
});

document.addEventListener('keydown', (event) => {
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
    if (event.key === 'Escape' && activeId) {
      event.preventDefault();
      const block = state?.file?.blocks.find((candidate) => candidate.id === activeId);
      const entry = block && entries.get(block.id);
      // An editor left without text would only take up space.
      if (block && entry && !draftOf(block) && entry.comment === '') {
        entries.delete(block.id);
        render();
      }
      goTo(activeId);
    }
    return;
  }
  const block = state?.file?.blocks.find((candidate) => candidate.id === activeId);
  const actions: Record<string, () => void> = {
    j: () => step(-1),
    k: () => step(1),
    f: openFileComment,
    ...(block && {
      a: () => block.status !== 'ok' && post({ type: 'approve', blockId: block.id }),
      c: () => openComment(block),
      e: () => block.status !== 'ok' && block.canPropose && !event.repeat && post({ type: 'propose', blockId: block.id }),
      o: () => block.canOpen && post({ type: 'open', blockId: block.id }),
    }),
  };
  const action = actions[event.key.toLowerCase()];
  if (!action || event.repeat && event.key.toLowerCase() === 'a') return;
  event.preventDefault();
  action();
});

post({ type: 'ready' });
