import type { Hints } from '../shared/shortcuts.ts';
import { isHeld, reportFocus } from './keys.ts';
import type { FromRecap, PartView, RecapItem, RecapState, ToRecap } from '../shared/protocol.ts';
import { codeText } from './code.ts';
import { button, h, swap, textarea } from './dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRecap): void };

const vscode = acquireVsCodeApi();
const post = (message: FromRecap): void => vscode.postMessage(message);
const app = document.getElementById('app')!;
let hints: Hints = {};
let state: RecapState | null = null;
/** `text` is the message exactly as it gets copied; `later` is what stays out of it; `last` was already sent. */
type View = 'message' | 'text' | 'later' | 'last';
let view: View = 'message';

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function quiet(label: string, onClick: () => void, key: string, title = ''): HTMLButtonElement {
  return button(label, onClick, { key, class: 'ghost', title });
}

/** A line with a switch at its end; the whole line can be clicked. */
function toggle(key: string, label: string, detail: string, on: boolean, change: (on: boolean) => void): HTMLElement {
  const id = `detail-${key}`;
  const box = h('input', { key, class: 'switch', attributes: { type: 'checkbox', role: 'switch', 'aria-label': label, 'aria-describedby': id } });
  box.checked = on;
  box.addEventListener('change', () => change(box.checked));
  return h('label', { class: 'toggle' },
    h('span', { class: 'toggle-text' }, h('span', {}, label), h('span', { class: 'quiet', attributes: { id } }, detail)), box);
}

/** The text being typed is newer than the one that has just arrived. */
function typed(key: string, received: string): string {
  const focused = document.activeElement;
  return focused instanceof HTMLTextAreaElement && focused.dataset['key'] === key ? focused.value : received;
}

// --- What is about the message as a whole ---

function card(title: string, hint: string | false, ...children: (HTMLElement | false)[]): HTMLElement {
  return h('section', { class: 'part' },
    h('div', { class: 'part-head' }, h('h2', {}, title), hint && h('p', { class: 'quiet' }, hint)), ...children);
}

function instructions(current: RecapState): HTMLElement {
  const note = textarea('note', 'Instructions for all changes', typed('note', current.note), (value) => post({ type: 'note', note: value }));
  note.placeholder = 'Optional. For example: Run the tests when you are done.';
  return card('General instructions', 'The agent reads them first, before your comments.', note,
    toggle('keep', 'Reuse in the next messages', 'Otherwise they are cleared after sending.', current.keepNote,
      (on) => post({ type: 'form', option: 'keepNote', on })));
}

function options(current: RecapState): HTMLElement {
  const option = (name: 'code' | 'verified' | 'reply', label: string, detail: string) =>
    toggle(`form:${name}`, label, detail, current[name], (on) => post({ type: 'form', option: name, on }));
  return card('Include in the message', false, h('div', { class: 'options' },
    option('code', 'The current code', 'Quotes each block. Otherwise only the file and the lines.'),
    option('verified', 'What not to change', 'Lists what is Ok and the changes you took out.'),
    option('reply', 'A request for brief replies', 'Asks for a short answer to each comment.')));
}

// --- What was already sent ---

/** Right after sending, until the next message is under way. */
function isFresh({ last, message }: RecapState): boolean {
  return message === '' && (last?.canTakeBack ?? false);
}

function hasLast({ last, unanswered }: RecapState): boolean {
  return last !== null || unanswered.length > 0;
}

function lastMessage(current: RecapState): HTMLElement[] {
  const { last } = current;
  if (!last) return [];
  const time = new Date(last.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return [
    isFresh(current) && h('div', { class: 'callout good', attributes: { role: 'status' } },
      h('strong', {}, '✓ Copied. Now paste it into the agent’s chat.'),
      h('p', { class: 'quiet' }, 'When the agent changes the code, the changed blocks come back for review.')),
    h('section', { class: 'entry', attributes: { 'aria-label': 'Last message' } },
      h('div', { class: 'entry-head' },
        h('strong', {}, `Sent ${time}`),
        h('span', { class: 'quiet' }, last.count === 0 ? 'instructions only' : plural(last.count, 'comment')),
        h('span', { class: 'space' }),
        last.canTakeBack && quiet('Undo sending', () => {
          view = 'message';
          post({ type: 'takeBack' });
        }, 'take-back', 'Not sent after all: the comments become drafts again'),
        button('Copy again', () => post({ type: 'copyLast' }), { key: 'copy-last' })),
      h('pre', { attributes: { tabindex: '0' } }, last.text)),
  ].filter((part) => part !== false);
}

/** Requests sent before that nothing shows to be settled. */
function unanswered(current: RecapState): HTMLElement {
  return card('Open requests', 'Sent before, and not settled yet.',
    ...current.unanswered.map((item) => h('div', { class: 'asked' },
      h('p', { class: 'quiet place' }, `${item.place} · ${item.news}`),
      h('p', { class: 'said' }, item.comment),
      h('div', { class: 'tools' },
        quiet('Ask again', () => post({ type: 'resend', threadId: item.id }), `resend:${item.id}`, 'Adds it to the new message'),
        quiet('Done', () => post({ type: 'discard', threadId: item.id }), `drop:${item.id}`, 'It is settled, or you no longer need it')))));
}

// --- The message, which is also where it is edited ---

function snippet(part: PartView & { kind: 'code' }, key: string): HTMLElement {
  return h('figure', {},
    // The proposed code has its title next to its button.
    part.role !== 'proposed' && h('figcaption', {}, part.title),
    h('div', { class: 'snippet scroll', key, attributes: { tabindex: '0', role: 'region', 'aria-label': part.title } },
      h('div', { class: 'lines' }, ...part.lines.map((line) =>
        h('div', { class: `line ${line.kind}` },
          h('code', {}, ...line.spans.map(([text, style, mark]) =>
            h('span', { class: `${style && `t-${style}`}${mark ? ' mark' : ''}`.trim() }, ...codeText(text)))))))));
}

function commentBox(item: RecapItem): HTMLElement {
  const key = `comment:${item.id}`;
  const comment = textarea(key, `Comment on ${item.title}`, typed(key, item.comment), (value) => {
    // Emptying it on the way to other words must not delete the draft.
    if (value.trim() !== '' || item.hasCode) post({ type: 'comment', threadId: item.id, comment: value });
  });
  comment.placeholder = item.hasCode ? 'Add a comment (optional)' : 'What should the agent change?';
  comment.addEventListener('blur', () => {
    if (comment.value.trim() !== '' || item.hasCode) return;
    comment.value = state?.items.find(({ id }) => id === item.id)?.comment ?? item.comment;
  });
  return h('div', {}, h('p', { class: 'caption' }, 'Your comment'), comment);
}

/** What the user proposes, whole, with a way to change it. */
function ownCode(item: RecapItem, content: HTMLElement): HTMLElement {
  return h('div', { class: 'own-code' },
    h('div', { class: 'entry-head' },
      h('span', { class: 'caption' }, 'Proposed code'),
      h('span', { class: 'space' }),
      item.canPropose && quiet('Edit code', () => post({ type: 'editCode', threadId: item.id }), `edit:${item.id}`)),
    content);
}

/** One comment, as the agent gets it, with everything that can be done to it. */
function entry(item: RecapItem, number: number | null, parts: readonly PartView[]): HTMLElement {
  const act = (type: 'discard' | 'acknowledge' | 'open') => () => post({ type, threadId: item.id });
  const place = item.kind === 'file' ? 'whole file' : [item.title, item.place].filter(Boolean).join(' · ');
  const section = h('section', { class: 'entry', attributes: { 'aria-label': `Comment on ${item.title}` } },
    h('div', { class: 'entry-head' },
      number !== null && h('span', { class: 'badge' }, String(number)),
      h('code', { class: 'path' }, item.path),
      h('span', { class: 'quiet place' }, place),
      h('span', { class: 'space' }),
      quiet(item.canOpen ? 'Go to code' : 'Show comment', act('open'), `open:${item.id}`),
      item.held
        ? button('Add to message', () => post({ type: 'hold', threadId: item.id, held: false }), { key: `hold:${item.id}` })
        : quiet('Send later', () => post({ type: 'hold', threadId: item.id, held: true }), `hold:${item.id}`,
          'Leaves it out of this message and keeps it for another one'),
      quiet('Delete', act('discard'), `discard:${item.id}`)),
    item.changed && h('div', { class: 'hint', attributes: { role: 'status' } },
      h('span', {}, 'The code changed after you wrote this.'),
      quiet('Keep comment', act('acknowledge'), `ack:${item.id}`)));

  // In the same order as in the text, with nothing left out.
  const before: HTMLElement[] = [];
  const after: HTMLElement[] = [];
  let commented = false;
  // When only the code around the block has to change, that is where it is edited from.
  const hasOwn = parts.some((part) => (part.kind === 'code' && part.role === 'proposed') || (part.kind === 'text' && part.proposal));
  parts.forEach((part, index) => {
    const key = `code:${item.id}:${index}`;
    if (part.kind === 'comment') commented = true;
    else if (part.kind === 'earlier') {
      before.push(h('div', {}, h('p', { class: 'caption' }, 'You asked before'), ...part.items.map((text) => h('p', { class: 'said' }, text))));
    }
    else if (part.kind === 'text') {
      const text = h('p', { class: 'said' }, part.text);
      if (part.proposal) after.push(ownCode(item, text));
      else (commented ? after : before).push(text);
    } else if (part.kind === 'code' && (part.role === 'proposed' || (part.role === 'outside' && !hasOwn))) after.push(ownCode(item, snippet(part, key)));
    else if (part.kind === 'code') (part.role === 'outside' ? after : before).push(snippet(part, key));
  });
  section.append(...before, commentBox(item), ...after);
  return section;
}

function sections(current: RecapState, parts: readonly PartView[]): HTMLElement[] {
  const all: HTMLElement[] = [];
  for (let start = 0; start < parts.length; ) {
    let end = start + 1;
    while (end < parts.length && parts[end]!.kind !== 'heading' && parts[end]!.kind !== 'closing') end += 1;
    const head = parts[start]!;
    const body = parts.slice(start + 1, end);
    start = end;
    if (head.kind === 'closing') all.push(h('p', { class: 'entry quiet' }, head.text));
    if (head.kind !== 'heading') continue;
    const item = current.items.find(({ id }) => id === head.threadId);
    if (item) all.push(entry(item, item.held ? null : head.number, body));
    // The instructions are at the top, where they are written.
    for (const part of body) {
      if (part.kind !== 'list') continue;
      all.push(h('section', { class: 'entry' },
        h('h3', {}, head.title),
        h('ul', {}, ...part.items.map(({ path, detail }) => h('li', {}, h('code', { class: 'path' }, path), detail)))));
    }
  }
  return all;
}

/** The title of a list of comments, with what can be done to all of them. */
function listHead(title: string, hint: string, ...actions: (HTMLElement | false)[]): HTMLElement {
  return h('div', { class: 'list-head' },
    h('h2', {}, title), h('p', { class: 'quiet' }, hint), h('span', { class: 'space' }), ...actions);
}

function deleteAll(): HTMLElement {
  return quiet('Delete all…', () => post({ type: 'discardAll' }), 'discard-all',
    'Deletes every comment and all proposed code that was not sent yet, also what is saved for later. Asks first.');
}

function empty(title: string, text: string): HTMLElement {
  return h('div', { class: 'nothing' }, h('p', {}, title), h('p', { class: 'quiet' }, text));
}

/** What is kept for another message, with the same room and actions as the message itself. */
function laterView(current: RecapState): HTMLElement[] {
  const held = current.items.filter((item) => item.held);
  return [
    listHead('Saved for later', 'Not in this message. They wait here until you add or delete them.',
      deleteAll(),
      held.length > 1 && button('Add all to message', () => {
        for (const item of held) post({ type: 'hold', threadId: item.id, held: false });
      }, { key: 'hold-none' })),
    ...sections(current, current.later),
  ];
}

function messageView(current: RecapState): HTMLElement[] {
  const leaving = current.items.filter((item) => !item.held).length;
  return [
    instructions(current),
    ...(leaving > 0 ? [listHead('Comments', 'The agent gets them in this order.', deleteAll())]
      : [empty(current.message === '' ? 'Nothing to send yet.' : 'No comments in this message, only your instructions.',
        'Write a comment or propose code, then come back here.')]),
    ...sections(current, current.parts),
  ];
}

function textView(current: RecapState): HTMLElement[] {
  if (current.message === '') return [empty('Nothing to send yet.', 'The text of the message will show up here.')];
  return [
    listHead('Plain text', 'Exactly what gets copied.',
      quiet('Edit a copy', () => post({ type: 'openText' }), 'text', 'Opens the text in an editor tab. Changes there do not come back here.')),
    h('section', { class: 'entry' }, h('pre', {}, current.message)),
  ];
}

function tabs(current: RecapState): HTMLElement {
  const tab = (label: string, name: View, count: number, title: string) => {
    const item = button(label, () => {
      view = name;
      render();
      window.scrollTo(0, 0);
    }, { key: `view:${name}`, class: 'view', title, pressed: view === name });
    if (count > 0) item.append(h('span', { class: 'badge' }, String(count)));
    return item;
  };
  const held = current.items.filter((item) => item.held).length;
  const waiting = current.unanswered.length;
  return h('div', { class: 'views', attributes: { role: 'group', 'aria-label': 'What to show' } },
    tab('Message', 'message', current.items.length - held, 'The new message, to check and change'),
    tab('Plain text', 'text', 0, 'The new message, exactly as it gets copied'),
    held > 0 && tab('Saved for later', 'later', held, 'Comments that are not in this message'),
    hasLast(current) && tab('Last message', 'last', waiting,
      waiting > 0 ? `What you sent before, with ${plural(waiting, 'open request')}` : 'What you sent before'));
}

const VIEWS: Record<View, (current: RecapState) => HTMLElement[]> = {
  message: messageView, text: textView, later: laterView, last: lastMessage,
};

function render(): void {
  if (!state) return;
  const current = state;
  if (view === 'later' && !current.items.some((item) => item.held)) view = 'message';
  if (view === 'last' && !hasLast(current)) view = 'message';
  const leaving = current.items.filter((item) => !item.held);
  const nothing = current.message === '';
  const withCode = leaving.filter((item) => item.hasCode).length;
  const summary = nothing ? 'Nothing to send yet' : [
    leaving.length > 0 ? plural(leaving.length, 'comment') : 'Instructions only',
    withCode > 0 && `${withCode} with your code`,
  ].filter(Boolean).join(', ');
  const isNew = view === 'message' || view === 'text';
  const aside = isNew ? options(current) : view === 'last' && current.unanswered.length > 0 && unanswered(current);
  swap(
    app,
    h('header', {}, h('div', { class: 'row wrap' },
      h('div', { class: 'titles' },
        h('h1', {}, 'Review and send'),
        h('p', { class: 'quiet' }, 'One message, to paste into the agent’s chat')),
      tabs(current))),
    h('main', { class: aside ? 'recap' : 'recap single-column' },
      h('div', { class: 'outbox', attributes: { role: 'region', 'aria-label': 'Message for the agent' } },
        current.error !== null && h('div', { class: 'callout', attributes: { role: 'alert' } }, current.error),
        isNew && current.toReview !== null && !nothing && h('div', { class: 'callout' },
          h('span', {}, `You have not read ${current.toReview} yet.`),
          h('span', { class: 'space' }),
          quiet('Continue review', () => post({ type: 'review' }), 'next')),
        ...VIEWS[view](current)),
      aside && h('aside', { class: 'scroll', key: `aside:${view}`, attributes: { 'aria-label': isNew ? 'About the message' : 'Open requests' } }, aside)),
    h('footer', { class: 'row' },
      h('span', { class: nothing ? 'quiet' : 'count' }, summary),
      h('span', { class: 'space' }),
      button('Copy only', () => post({ type: 'copy' }), {
        key: 'copy', disabled: nothing, title: 'Copies the message. Your comments stay here as drafts.',
      }),
      button('Copy and mark as sent', () => post({ type: 'send' }), {
        key: 'send', class: 'primary', shortcut: hints.send, disabled: nothing,
        title: 'Copies the message and starts a new round. You can undo it.',
      })),
  );
}

window.addEventListener('message', (event: MessageEvent<ToRecap>) => {
  if (event.data.type === 'hints') {
    ({ hints } = event.data);
    if (state) render();
    return;
  }
  if (event.data.type === 'key') {
    if (event.data.action === 'send' && !isHeld() && state && state.message !== '') post({ type: 'send' });
    return;
  }
  if (JSON.stringify(event.data.state) === JSON.stringify(state)) return;
  const sent = isFresh(event.data.state) && event.data.state.last?.at !== state?.last?.at;
  // Work on the next message began somewhere else; from this page the tab only changes on a click.
  const started = state?.message === '' && event.data.state.message !== '' && !document.hasFocus();
  state = event.data.state;
  if (sent) view = 'last';
  else if (started && view === 'last') view = 'message';
  render();
  if (sent) window.scrollTo(0, 0);
});

reportFocus((on) => post({ type: 'focused', on }));
post({ type: 'ready' });
