import type { OutsideChange } from '../../core/edits/proposal.ts';
import type { LineRange } from '../../core/types.ts';
import type { BlockView, FileView, LineView, ThreadView } from '../../shared/protocol.ts';
import { plainCode, proposedCode } from '../common/code.ts';
import { button, h, textarea } from '../common/dom.ts';
import { rangeText, rowOf } from './lines.ts';
import { cancelled, type Entry, inOld, lineEntries, type LineEntry, page, post } from './page.ts';
import { setActive } from './reading.ts';
import {
  cancelCode, closeFileComment, closeLineComment, continueCode, discardDraft, draftOf, fileDraft, finishCode, openCode, save, writeCode,
} from './writing.ts';

// How comments and proposed code look.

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
        ...(draft && { title: `Deletes your comment.${page.hints.undo ? ` ${page.hints.undo} brings it back.` : ''}` }),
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
export function placeNotes(block: BlockView, code: HTMLElement | false): HTMLElement[] {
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

export function fileCard(file: FileView): HTMLElement | null {
  const sent = file.comments.filter((thread) => thread.state === 'sent');
  const entry = page.fileEntry;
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
export function history(thread: ThreadView, block?: BlockView): HTMLElement {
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
export function shownDraft({ id, subject, comment, code }: ThreadView): HTMLElement {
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
export function loose(thread: ThreadView): HTMLElement {
  const { id, where } = thread;
  const draft = thread.state === 'draft';
  const active = id === page.activeId;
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
    draft ? button('Delete draft', () => post({ type: 'discard', threadId: id }), { key: `dismiss:${id}`, shortcut: page.hints.deleteDraft })
      : button('Done', () => post({ type: 'discard', threadId: id }), {
        key: `dismiss:${id}`, class: 'primary', title: 'It is settled, or you no longer need it',
      }),
    !draft && button('Ask again', () => post({ type: 'resend', threadId: id }), {
      key: `resend:${id}`, title: 'Turns it back into a draft, for the next message',
    }),
    h('span', { class: 'space' }),
    where?.canOpen && button('Go to code', () => post({ type: 'goToCode', threadId: id }), {
      key: `code:${id}`, class: 'link', shortcut: page.hints.open,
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

export function composer(block: BlockView, entry: Entry): HTMLElement {
  const draft = draftOf(block);
  const comment = textarea(`comment:${block.id}`, 'Comment for the agent', entry.comment, (value) => {
    entry.comment = value;
    save(block.id, entry);
  });
  const { editor } = entry;
  comment.placeholder = editor || draft?.code ? 'Add a comment (optional)' : 'What should the agent change?';

  const discard = button(draft ? 'Delete draft' : 'Close', () => discardDraft(block), {
    ...(draft && { shortcut: page.hints.deleteDraft }),
    key: `discard:${block.id}`, ...(!draft?.code && { class: 'link' }),
    ...(draft && { title: `Deletes your ${[draft.code && 'code', draft.comment.trim() && 'comment'].filter(Boolean).join(' and ')}.${page.hints.undo ? ` ${page.hints.undo} brings it back.` : ''}` }),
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
          key: `done:${block.id}`, shortcut: page.hints.done, title: 'Keeps your version for the agent and closes the editor',
        }),
        button('Write to file', () => writeCode(block, entry), {
          key: `apply:${block.id}`, shortcut: page.hints.write, title: 'Writes your version to the file now, without the agent, and marks the block Ok',
        }),
        button('Cancel', () => cancelCode(block, entry), {
          key: `cancel:${block.id}`, shortcut: page.hints.cancel, title: 'Goes back to what was here before you started writing',
        }),
        h('span', { class: 'space' }),
        button('Continue in VS Code editor', () => continueCode(block, entry), {
          key: `full:${block.id}`, shortcut: page.hints.open, class: 'link', title: 'For suggestions and errors from the language support',
        })),
    );
  } else if (draft?.code) {
    const onlyAround = draft.outside.length > 0 && draft.code.length > 0 &&
      draft.code.every(({ kind }) => kind === 'context' || kind === 'gap');
    parts.unshift(
      ...(onlyAround ? [] : [h('div', { class: 'row label' }, 'Your code'), proposedCode(draft.code)]),
      ...elsewhere(draft.outside, onlyAround ? 'Your changes elsewhere in this file' : 'Also elsewhere in this file'),
      h('div', { class: 'row' },
        button('Edit code', () => openCode(block), { key: `edit:${block.id}`, shortcut: page.hints.propose }),
        button('Write to file', () => post({ type: 'apply', threadId: draft.id }), {
          key: `apply:${block.id}`, shortcut: page.hints.write, disabled: draft.changed,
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

/** An image, or a file that was only renamed, is commented on as a file. */
export function commentOn({ subject }: BlockView): string {
  return subject === 'Whole file' ? 'Comment on file' : 'Comment on block';
}

export function changedWarning(draft: ThreadView): HTMLElement {
  return h('div', { class: 'warning', attributes: { role: 'status' } },
    h('span', {}, 'Check that your comment still fits.'),
    h('span', { class: 'space' }),
    button('Keep comment', () => post({ type: 'acknowledge', threadId: draft.id }), { key: `ack:${draft.id}`, class: 'link' }));
}

export function droppedVersion(block: BlockView): HTMLElement {
  return h('div', { class: 'row history', attributes: { role: 'status' } },
    h('span', { class: 'quiet' }, 'You dropped your version.'),
    button('Undo', () => openCode(block, cancelled.get(block.id)?.version), {
      key: `restore:${block.id}`, ...(page.lastCancelled === block.id && { shortcut: page.hints.undo }), class: 'link',
    }));
}
