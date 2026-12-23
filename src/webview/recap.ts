import type { FromRecap, RecapItem, RecapState, ToRecap } from '../shared/protocol.ts';
import { proposedCode } from './code.ts';
import { button, h, swap, textarea } from './dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRecap): void };

const vscode = acquireVsCodeApi();
const post = (message: FromRecap): void => vscode.postMessage(message);
const app = document.getElementById('app')!;
let state: RecapState | null = null;

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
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
  const note = textarea('note', 'Note about the whole change', typed('note', current.note), (value) => post({ type: 'note', note: value }));
  note.placeholder = 'Anything that applies to all of it, such as “Run the tests when you are done.”';
  return h(
    'section',
    { class: 'part' },
    h('div', { class: 'row' },
      h('h2', {}, 'Note'),
      h('span', { class: 'space' }),
      checkbox('keep', 'Keep for next messages', current.keepNote, (on) => post({ type: 'form', option: 'keepNote', on }))),
    note,
  );
}

function itemCard(item: RecapItem): HTMLElement {
  const key = `comment:${item.id}`;
  const act = (type: 'discard' | 'acknowledge' | 'switchMode' | 'removeCode' | 'open' | 'editCode') =>
    () => post({ type, threadId: item.id });
  const comment = textarea(key, `Comment on ${item.title}`, typed(key, item.comment), (value) => {
    // Emptying it on the way to other words must not delete the draft.
    if (value.trim() !== '' || item.code) post({ type: 'comment', threadId: item.id, comment: value });
  });
  comment.placeholder = item.code ? 'Add a comment to your code' : 'What should the agent change?';
  comment.addEventListener('blur', () => {
    if (comment.value.trim() !== '' || item.code) return;
    comment.value = state?.items.find(({ id }) => id === item.id)?.comment ?? item.comment;
  });
  const exact = item.mode === 'exact';
  const include = checkbox(`hold:${item.id}`, '', !item.held, (on) => post({ type: 'hold', threadId: item.id, held: !on }),
    'In this message. Unchecked drafts stay for a later one.');
  include.querySelector('input')!.setAttribute('aria-label', `Include ${item.title} in the message`);

  return h(
    'article',
    { class: `block draft${item.held ? ' held' : ''}`, attributes: { 'aria-label': `Draft on ${item.title}` } },
    h('div', { class: 'head row' },
      include,
      h('span', { class: 'title' }, item.title),
      h('span', { class: 'quiet' }, [item.place, item.own && 'edited by you', item.held && 'kept for later'].filter(Boolean).join(' · ')),
      h('span', { class: 'space' }),
      button('Open', act('open'), { key: `open:${item.id}`, class: 'link', title: 'Shows the code in the review' }),
      button('Delete', act('discard'), { key: `discard:${item.id}`, class: 'link' })),
    item.changed && h('div', { class: 'warning', attributes: { role: 'status' } },
      h('span', {}, 'The code has changed since you wrote this.'),
      h('span', { class: 'space' }),
      button('Still valid', act('acknowledge'), { key: `ack:${item.id}`, class: 'link' })),
    item.kind === 'loose' && h('div', { class: 'warning', attributes: { role: 'status' } },
      'Its block is gone. The message quotes the code as it was.'),
    h('div', { class: 'composer' },
      comment,
      item.code && h('div', { class: 'row label' },
        'Your code',
        h('span', { class: 'quiet' }, exact ? 'to use exactly as is' : 'a sketch to improve'),
        h('span', { class: 'space' }),
        item.canPropose && button('Edit', act('editCode'), { key: `edit:${item.id}`, class: 'link' }),
        button(exact ? 'Make it a sketch' : 'Use exactly as is', act('switchMode'), { key: `mode:${item.id}`, class: 'link' }),
        button('Remove code', act('removeCode'), { key: `nocode:${item.id}`, class: 'link' })),
      item.code && proposedCode(item.code),
      item.outside > 0 && h('p', { class: 'quiet' }, `Also ${plural(item.outside, 'change')} elsewhere in the file.`)),
  );
}

function drafts(current: RecapState): HTMLElement {
  const { items } = current;
  const section = h('section', { class: 'part' },
    h('div', { class: 'row' },
      h('h2', {}, 'Comments and code'),
      items.some((item) => item.held) && h('span', { class: 'quiet' }, `${plural(items.filter((item) => item.held).length, 'draft')} kept for later`)));
  if (items.length === 0) {
    section.append(h('p', { class: 'quiet' }, 'No drafts. Comment on a block or propose code, and it shows up here.'));
  }
  let path = '';
  for (const item of items) {
    if (item.path !== path) section.append(h('h3', {}, item.path));
    path = item.path;
    section.append(itemCard(item));
  }
  return section;
}

function unanswered(current: RecapState): HTMLElement | false {
  return current.unanswered.length > 0 && h(
    'section',
    { class: 'part' },
    h('h2', {}, current.message === '' ? 'Waiting for the agent' : 'Sent before, not acted on'),
    h('p', { class: 'quiet' }, 'The code these are about has not changed yet.'),
    ...current.unanswered.map((item) => h('div', { class: 'earlier' },
      h('div', { class: 'row' },
        h('span', { class: 'quiet' }, item.place),
        h('span', { class: 'space' }),
        button('Send again', () => post({ type: 'resend', threadId: item.id }), { key: `resend:${item.id}`, class: 'link' }),
        button('Drop', () => post({ type: 'discard', threadId: item.id }), { key: `drop:${item.id}`, class: 'link' })),
      h('p', { class: 'comment' }, item.comment))),
  );
}

// --- The message itself ---

function preview(current: RecapState): HTMLElement {
  const { message } = current;
  const option = (name: 'code' | 'verified' | 'reply', label: string, title: string) =>
    checkbox(`form:${name}`, label, current[name], (on) => post({ type: 'form', option: name, on }), title);
  return h(
    'section',
    { class: 'part preview' },
    h('div', { class: 'row' },
      h('h2', {}, 'Message'),
      h('span', { class: 'space' }),
      message !== '' && button('Open as text', () => post({ type: 'openText' }), {
        key: 'text', class: 'link', title: 'Opens a copy in the editor, to change by hand',
      })),
    h('div', { class: 'row options' },
      option('code', 'Current code', 'Quotes each block. Without it, the agent gets only the file and the lines.'),
      option('verified', 'Verified blocks', 'Lists what you marked OK, as not to be modified.'),
      option('reply', 'Ask for a short reply', 'Asks the agent to answer each comment briefly.')),
    message === ''
      ? h('p', { class: 'quiet' }, 'Nothing to send yet.')
      : h('pre', { class: 'scroll', key: 'message', attributes: { tabindex: '0', 'aria-label': 'Message for the agent' } }, message),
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
  return h(
    'section',
    { class: `part last${fresh ? ' fresh' : ''}`, attributes: { role: 'status' } },
    h('div', { class: 'row' },
      h('strong', {}, fresh ? '✓ Copied and marked as sent' : 'Last message'),
      h('span', { class: 'quiet' }, `${time} · ${last.count === 0 ? 'note only' : plural(last.count, 'comment')}`),
      h('span', { class: 'space' }),
      button('Copy again', () => post({ type: 'copyLast' }), { key: 'copy-last', class: 'link' }),
      last.canTakeBack && button('Undo', () => post({ type: 'takeBack' }), {
        key: 'take-back', class: 'link', title: 'Turns the comments back into drafts',
      })),
    fresh && h('p', { class: 'quiet' }, 'Paste it into the agent’s chat. The blocks it changes come back to review.'),
    h('details', { key: 'last-text' }, h('summary', {}, 'Show the text'), h('pre', { attributes: { tabindex: '0' } }, last.text)),
  );
}

function render(): void {
  if (!state) return;
  const current = state;
  const leaving = current.items.filter((item) => !item.held);
  const empty = current.message === '';
  const open = app.querySelector<HTMLDetailsElement>('[data-key="last-text"]')?.open ?? false;
  const summary = empty ? 'Nothing to send' : [
    leaving.length > 0 ? plural(leaving.length, 'comment') : 'Note only',
    leaving.some((item) => item.code) && `${leaving.filter((item) => item.code).length} with code`,
    `${current.message.length.toLocaleString('en')} characters`,
  ].filter(Boolean).join(' · ');
  swap(
    app,
    h('header', {}, h('div', { class: 'row' },
      h('h1', {}, 'Message for the agent'),
      h('span', { class: 'space' }),
      button('Back to review', () => post({ type: 'review' }), { key: 'review', class: 'link' }))),
    h('main', { class: 'recap' },
      h('div', { class: 'column' },
        current.error !== null && h('div', { class: 'warning', attributes: { role: 'alert' } }, current.error),
        isFresh(current) && lastSent(current),
        current.toReview > 0 && !empty && h('div', { class: 'warning' },
          h('span', {}, `${plural(current.toReview, 'block is', 'blocks are')} still to review.`),
          h('span', { class: 'space' }),
          button('Review next', () => post({ type: 'review' }), { key: 'next', class: 'link' })),
        unanswered(current),
        noteCard(current),
        drafts(current),
        !isFresh(current) && lastSent(current)),
      preview(current)),
    h('footer', { class: 'row' },
      h('span', { class: 'count' }, summary),
      h('span', { class: 'space' }),
      button('Copy', () => post({ type: 'copy' }), {
        key: 'copy', disabled: empty, title: 'Copies the message; the drafts stay as they are',
      }),
      button('Copy and mark as sent', () => post({ type: 'send' }), {
        key: 'send', class: 'primary', shortcut: 'Ctrl+Enter', disabled: empty, title: 'Copies the message and closes this round',
      })),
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
