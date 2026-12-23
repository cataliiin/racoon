import type { FromRecap, PartView, RecapItem, RecapState, ToRecap } from '../shared/protocol.ts';
import { codeText, proposedCode } from './code.ts';
import { button, focusKey, h, swap, textarea } from './dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRecap): void };

const vscode = acquireVsCodeApi();
const post = (message: FromRecap): void => vscode.postMessage(message);
const app = document.getElementById('app')!;
let state: RecapState | null = null;
/** The message as text, exactly as it gets copied, instead of formatted. */
let plain = false;
/** The draft being worked on; its place in the message is highlighted. */
let activeId: string | null = null;

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function quiet(label: string, onClick: () => void, key: string, title = ''): HTMLButtonElement {
  return button(label, onClick, { key, class: 'ghost', title });
}

function checkbox(key: string, label: string, on: boolean, change: (on: boolean) => void, title = ''): HTMLElement {
  const box = h('input', { key, attributes: { type: 'checkbox' } });
  box.checked = on;
  box.addEventListener('change', () => change(box.checked));
  return h('label', { class: 'check', title }, box, label);
}

/** The text being typed is newer than the one that has just arrived. */
function typed(key: string, received: string): string {
  const focused = document.activeElement;
  return focused instanceof HTMLTextAreaElement && focused.dataset['key'] === key ? focused.value : received;
}

// --- What goes into the message ---

function noteCard(current: RecapState): HTMLElement {
  const note = textarea('note', 'Instructions for all changes', typed('note', current.note), (value) => post({ type: 'note', note: value }));
  note.placeholder = 'Optional. For example: Run the tests when you are done.';
  return h(
    'section',
    { class: 'part' },
    h('div', { class: 'part-head' },
      h('h2', {}, 'Instructions for all changes'),
      h('span', { class: 'space' }),
      checkbox('keep', 'Keep for next time', current.keepNote, (on) => post({ type: 'form', option: 'keepNote', on }),
        'Adds the same instructions to your next messages too')),
    note,
  );
}

function itemCard(item: RecapItem, number: number | null): HTMLElement {
  const key = `comment:${item.id}`;
  const act = (type: 'discard' | 'acknowledge' | 'switchMode' | 'removeCode' | 'open' | 'editCode') =>
    () => post({ type, threadId: item.id });
  const comment = textarea(key, `Comment on ${item.title}`, typed(key, item.comment), (value) => {
    // Emptying it on the way to other words must not delete the draft.
    if (value.trim() !== '' || item.code) post({ type: 'comment', threadId: item.id, comment: value });
  });
  comment.placeholder = item.code ? 'Add a comment (optional)' : 'What should the agent change?';
  comment.addEventListener('blur', () => {
    if (comment.value.trim() !== '' || item.code) return;
    comment.value = state?.items.find(({ id }) => id === item.id)?.comment ?? item.comment;
  });
  const exact = item.mode === 'exact';
  const warning = item.changed ? 'The code changed after you wrote this.'
    : item.kind === 'loose' ? 'This code was rewritten, or it is not among the changes you are reviewing now. The agent gets it as it was.'
    : null;

  const card = h(
    'article',
    { class: `card${item.held ? ' held' : ''}${item.id === activeId ? ' active' : ''}`, attributes: { 'aria-label': `Comment on ${item.title}`, 'data-card': item.id } },
    h('div', { class: 'card-head' },
      number !== null && h('span', { class: 'badge' }, String(number)),
      h('span', { class: 'title' }, item.title),
      h('span', { class: 'quiet' }, [item.held && item.path, item.place, item.own && 'edited by you'].filter(Boolean).join(' · ')),
      h('span', { class: 'space' }),
      quiet('Go to code', act('open'), `open:${item.id}`),
      quiet(item.held ? 'Add to message' : 'Send later', () => post({ type: 'hold', threadId: item.id, held: !item.held }), `hold:${item.id}`,
        item.held ? '' : 'Leaves it out of this message and keeps it for another one'),
      quiet('Delete', act('discard'), `discard:${item.id}`)),
    warning && h('div', { class: 'hint', attributes: { role: 'status' } },
      h('span', {}, warning),
      item.changed && quiet('Keep comment', act('acknowledge'), `ack:${item.id}`)),
    comment,
    item.code && h('div', { class: 'own-code' },
      h('div', { class: 'card-head' },
        h('strong', {}, 'Your code'),
        h('span', { class: 'quiet' }, exact ? 'The agent uses it as written' : 'The agent may improve it'),
        h('span', { class: 'space' }),
        quiet(exact ? 'Allow changes' : 'Use as written', act('switchMode'), `mode:${item.id}`),
        item.canPropose && quiet('Edit', act('editCode'), `edit:${item.id}`),
        quiet('Remove', act('removeCode'), `nocode:${item.id}`)),
      proposedCode(item.code),
      item.outside > 0 && h('p', { class: 'quiet' }, `Also ${plural(item.outside, 'change')} elsewhere in the file.`)),
  );
  card.addEventListener('focusin', () => activate(item.id));
  return card;
}

function comments(current: RecapState): HTMLElement {
  const leaving = current.items.filter((item) => !item.held);
  const section = h('section', { class: 'part' }, h('div', { class: 'part-head' }, h('h2', {}, 'Comments')));
  if (leaving.length === 0) {
    section.append(h('div', { class: 'nothing' },
      h('p', {}, 'No comments to send.'),
      h('p', { class: 'quiet' }, 'Comment on a block or propose code, then come back here.')));
  }
  let path = '';
  leaving.forEach((item, index) => {
    if (item.path !== path) section.append(h('h3', {}, item.path));
    path = item.path;
    section.append(itemCard(item, index + 1));
  });
  return section;
}

function later(current: RecapState): HTMLElement | false {
  const held = current.items.filter((item) => item.held);
  return held.length > 0 && h(
    'section',
    { class: 'part' },
    h('div', { class: 'part-head' }, h('h2', {}, 'Saved for later'), h('span', { class: 'quiet' }, 'Not in this message')),
    ...held.map((item) => itemCard(item, null)),
  );
}

function unanswered(current: RecapState): HTMLElement | false {
  const waiting = current.message === '';
  return current.unanswered.length > 0 && h(
    'section',
    { class: 'part' },
    h('div', { class: 'part-head' },
      h('h2', {}, waiting ? 'Waiting for the agent' : 'Asked before, still unchanged'),
      !waiting && h('span', { class: 'quiet' }, 'Not in this message')),
    ...current.unanswered.map((item) => h('div', { class: 'card earlier' },
      h('div', { class: 'card-head' },
        h('span', { class: 'quiet' }, item.place),
        h('span', { class: 'space' }),
        quiet('Ask again', () => post({ type: 'resend', threadId: item.id }), `resend:${item.id}`, 'Adds it to this message'),
        quiet('Drop', () => post({ type: 'discard', threadId: item.id }), `drop:${item.id}`, 'You no longer need this change')),
      h('p', { class: 'comment' }, item.comment))),
  );
}

// --- The message itself ---

function partOf(part: Exclude<PartView, { kind: 'heading' }>): HTMLElement {
  switch (part.kind) {
    case 'text': return h('p', { class: 'said' }, part.text);
    case 'comment': return h('p', { class: 'said strong' }, part.text);
    case 'closing': return h('p', { class: 'said closing' }, part.text);
    case 'list':
      return h('ul', {}, ...part.items.map(({ path, detail }) => h('li', {}, h('code', { class: 'path' }, path), detail)));
    case 'code':
      return h('figure', {},
        h('figcaption', {}, part.title),
        h('div', { class: 'snippet', attributes: { tabindex: '0', role: 'region', 'aria-label': part.title } },
          h('div', { class: 'lines' }, ...part.lines.map((line) =>
            h('div', { class: `line ${line.kind}` },
              h('code', {}, ...line.spans.map(([text, style]) => h('span', { class: style && `t-${style}` }, ...codeText(text)))))))));
  }
}

/** The message as the agent will understand it. Built from its parts, never from HTML. */
function formatted(parts: readonly PartView[]): HTMLElement[] {
  const sections: HTMLElement[] = [];
  for (const part of parts) {
    if (part.kind === 'heading') {
      const { threadId, number, path, title } = part;
      sections.push(h(
        'section',
        { class: threadId !== null && threadId === activeId ? 'active' : '', attributes: threadId ? { 'data-section': threadId } : {} },
        h('h4', {},
          threadId !== null && button(String(number), () => focusKey(`comment:${threadId}`), {
            key: `to:${threadId}`, class: 'badge', title: 'Edit this comment',
          }),
          path !== null && h('code', { class: 'path' }, path),
          h('span', { class: path === null ? '' : 'quiet' }, title)),
      ));
    } else if (part.kind === 'closing' || sections.length === 0) {
      sections.push(h('section', {}, partOf(part)));
    } else sections.at(-1)!.append(partOf(part));
  }
  return sections;
}

function preview(current: RecapState): HTMLElement {
  const { message } = current;
  const option = (name: 'code' | 'verified' | 'reply', label: string, title: string) =>
    checkbox(`form:${name}`, label, current[name], (on) => post({ type: 'form', option: name, on }), title);
  const view = (label: string, on: boolean) => {
    const item = button(label, () => {
      plain = on;
      render();
    }, { key: `view:${label}`, class: 'tab' });
    item.setAttribute('aria-pressed', String(plain === on));
    return item;
  };
  return h(
    'section',
    { class: 'document', attributes: { 'aria-label': 'Message for the agent' } },
    h('div', { class: 'toolbar' },
      h('div', { class: 'tabs', attributes: { role: 'group', 'aria-label': 'How to show the message' } },
        view('Preview', false), view('Plain text', true)),
      h('span', { class: 'space' }),
      message !== '' && quiet('Edit a copy', () => post({ type: 'openText' }), 'text', 'Opens the text in an editor tab. Changes there do not come back here.')),
    h('div', { class: 'scroll page', key: plain ? 'page:plain' : 'page', attributes: { tabindex: '0' } },
      ...(message === '' ? [h('div', { class: 'nothing' }, h('p', { class: 'quiet' }, 'The message shows up here.'))]
        : plain ? [h('pre', {}, message)]
        : formatted(current.parts))),
    h('div', { class: 'toolbar options' },
      h('span', { class: 'quiet' }, 'Include'),
      option('code', 'current code', 'The code of each block you commented on. Without it, the agent only gets the file and the lines.'),
      option('verified', 'what is already OK', 'Tells the agent not to touch the blocks you marked OK.'),
      option('reply', 'a request for short replies', 'Asks for a brief answer to each comment.')),
  );
}

/** Right after sending; it becomes a detail once the next message is under way. */
function isFresh({ last, message }: RecapState): boolean {
  return message === '' && (last?.canTakeBack ?? false);
}

function lastSent(current: RecapState): HTMLElement | false {
  const { last } = current;
  if (!last) return false;
  const fresh = isFresh(current);
  const time = new Date(last.at).toLocaleString('en-GB', { ...(!fresh && { dateStyle: 'medium' }), timeStyle: 'short' });
  const count = last.count === 0 ? 'instructions only' : plural(last.count, 'comment');
  return h(
    'section',
    { class: `part card last${fresh ? ' fresh' : ''}`, attributes: { role: 'status' } },
    h('div', { class: 'card-head' },
      h('strong', {}, fresh ? '✓ Copied. Now paste it into the agent’s chat.' : 'Last message'),
      h('span', { class: 'quiet' }, `${count} · ${time}`),
      h('span', { class: 'space' }),
      quiet('Copy again', () => post({ type: 'copyLast' }), 'copy-last'),
      last.canTakeBack && quiet('Undo', () => post({ type: 'takeBack' }), 'take-back', 'Not sent after all: the comments become drafts again')),
    fresh && h('p', { class: 'quiet' }, 'When the agent changes the code, the changed blocks come back for review.'),
    h('details', { key: 'last-text' }, h('summary', {}, 'Show message'), h('pre', { attributes: { tabindex: '0' } }, last.text)),
  );
}

/** Marks the draft being worked on, here and in the message. */
function activate(id: string): void {
  if (activeId === id) return;
  activeId = id;
  for (const item of app.querySelectorAll<HTMLElement>('[data-card], [data-section]')) {
    item.classList.toggle('active', (item.dataset['card'] ?? item.dataset['section']) === id);
  }
  const page = app.querySelector<HTMLElement>('.page');
  const section = app.querySelector<HTMLElement>(`[data-section="${CSS.escape(id)}"]`);
  if (page && section) page.scrollTo({ top: section.offsetTop - 12 });
}

function render(): void {
  if (!state) return;
  const current = state;
  const leaving = current.items.filter((item) => !item.held);
  const empty = current.message === '';
  const open = app.querySelector<HTMLDetailsElement>('[data-key="last-text"]')?.open ?? false;
  const withCode = leaving.filter((item) => item.code).length;
  const summary = empty ? '' : [
    leaving.length > 0 ? plural(leaving.length, 'comment') : 'Instructions only',
    withCode > 0 && `${withCode} with your code`,
  ].filter(Boolean).join(', ');
  swap(
    app,
    h('header', {}, h('div', { class: 'row' },
      button('‹', () => post({ type: 'review' }), { key: 'review', class: 'icon', title: 'Back to review' }),
      h('h1', {}, 'Review and send'),
      h('span', { class: 'quiet' }, summary),
      h('span', { class: 'space' }),
      button('Copy only', () => post({ type: 'copy' }), {
        key: 'copy', disabled: empty, title: 'Copies the message. Your comments stay here as drafts.',
      }),
      button('Copy and mark as sent', () => post({ type: 'send' }), {
        key: 'send', class: 'primary', shortcut: 'Ctrl+Enter', disabled: empty,
        title: 'Copies the message and starts a new round. You can undo it.',
      }))),
    h('main', { class: 'recap' },
      h('div', { class: 'column' },
        current.error !== null && h('div', { class: 'callout', attributes: { role: 'alert' } }, current.error),
        isFresh(current) && lastSent(current),
        current.toReview > 0 && !empty && h('div', { class: 'callout' },
          h('span', {}, `You have not checked ${plural(current.toReview, 'block')} yet.`),
          h('span', { class: 'space' }),
          quiet('Continue review', () => post({ type: 'review' }), 'next')),
        unanswered(current),
        comments(current),
        noteCard(current),
        later(current),
        !isFresh(current) && lastSent(current)),
      preview(current)),
  );
  const details = app.querySelector<HTMLDetailsElement>('[data-key="last-text"]');
  if (details) details.open = open;
}

window.addEventListener('message', (event: MessageEvent<ToRecap>) => {
  if (event.data.type !== 'recap') return;
  if (JSON.stringify(event.data.state) === JSON.stringify(state)) return;
  const sent = isFresh(event.data.state) && event.data.state.last?.at !== state?.last?.at;
  state = event.data.state;
  render();
  if (sent) window.scrollTo(0, 0);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.repeat || event.isComposing) return;
  event.preventDefault();
  if (state && state.message !== '') post({ type: 'send' });
});

post({ type: 'ready' });
