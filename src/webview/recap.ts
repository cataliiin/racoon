import type { FromRecap, PartView, RecapItem, RecapState, ToRecap } from '../shared/protocol.ts';
import { codeText, proposedCode } from './code.ts';
import { button, h, swap, textarea } from './dom.ts';

declare function acquireVsCodeApi(): { postMessage(message: FromRecap): void };

const vscode = acquireVsCodeApi();
const post = (message: FromRecap): void => vscode.postMessage(message);
const app = document.getElementById('app')!;
let state: RecapState | null = null;
/** Shows the message as text, exactly as it gets copied. */
let plain = false;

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

// --- On the left: what is about the message as a whole ---

function aside(title: string, hint: string | false, ...children: (HTMLElement | false)[]): HTMLElement {
  return h(
    'section',
    { class: 'part' },
    h('div', { class: 'part-head' }, h('h2', {}, title), hint && h('p', { class: 'quiet' }, hint)),
    ...children,
  );
}

function instructions(current: RecapState): HTMLElement {
  const note = textarea('note', 'Instructions for all changes', typed('note', current.note), (value) => post({ type: 'note', note: value }));
  note.placeholder = 'For example: Run the tests when you are done.';
  return aside('General instructions', 'Optional. The agent reads them first, before your comments.', note,
    toggle('keep', 'Reuse in the next messages', 'Otherwise they are cleared after sending.', current.keepNote,
      (on) => post({ type: 'form', option: 'keepNote', on })));
}

function options(current: RecapState): HTMLElement {
  const option = (name: 'code' | 'verified' | 'reply', label: string, detail: string) =>
    toggle(`form:${name}`, label, detail, current[name], (on) => post({ type: 'form', option: name, on }));
  return aside('Also tell the agent', false, h('div', { class: 'options' },
    option('code', 'The current code', 'Quotes each block. Otherwise only the file and the lines.'),
    option('verified', 'What not to change', 'Lists what is OK and the changes you took out.'),
    option('reply', 'To reply briefly', 'Asks for a short answer to each comment.')));
}

function row(place: string, comment: string, ...actions: HTMLElement[]): HTMLElement {
  return h('div', { class: 'entry' },
    h('p', { class: 'quiet place' }, place),
    h('p', { class: 'said' }, comment),
    h('div', { class: 'tools' }, ...actions));
}

function later(current: RecapState): HTMLElement | false {
  const held = current.items.filter((item) => item.held);
  return held.length > 0 && aside('Saved for later', 'Not in this message', ...held.map((item) => row(
    `${item.path} · ${item.title}`,
    item.comment.trim() || 'Your proposed code',
    quiet('Add to message', () => post({ type: 'hold', threadId: item.id, held: false }), `hold:${item.id}`),
    quiet('Go to code', () => post({ type: 'open', threadId: item.id }), `open:${item.id}`),
    quiet('Delete', () => post({ type: 'discard', threadId: item.id }), `discard:${item.id}`),
  )));
}

/** Right after sending; it becomes a detail once the next message is under way. */
function isFresh({ last, message }: RecapState): boolean {
  return message === '' && (last?.canTakeBack ?? false);
}

function sentAt({ at, count }: NonNullable<RecapState['last']>, short: boolean): string {
  const time = new Date(at).toLocaleString('en-GB', { ...(!short && { dateStyle: 'medium' }), timeStyle: 'short' });
  return `${count === 0 ? 'instructions only' : plural(count, 'comment')} · ${time}`;
}

/** Everything about what was already sent: when, its text, and what the agent has not changed. */
function lastCard(current: RecapState): HTMLElement | false {
  const { last } = current;
  if (!last && current.unanswered.length === 0) return false;
  const fresh = isFresh(current);
  const waiting = current.message === '';
  return h(
    'section',
    { class: `sent-card${fresh ? ' fresh' : ''}`, attributes: fresh ? { role: 'status' } : {} },
    h('div', { class: 'part-head' },
      h('h2', {}, fresh ? '✓ Copied. Now paste it into the agent’s chat.' : last ? 'Last message' : 'Sent before'),
      last && h('span', { class: 'quiet' }, sentAt(last, fresh))),
    fresh && h('p', { class: 'quiet' }, 'When the agent changes the code, the changed blocks come back for review.'),
    last && h('div', { class: 'tools' },
      quiet('Copy again', () => post({ type: 'copyLast' }), 'copy-last'),
      last.canTakeBack && quiet('Undo', () => post({ type: 'takeBack' }), 'take-back', 'Not sent after all: the comments become drafts again')),
    last && h('details', { key: 'last-text' }, h('summary', {}, 'Show message'), h('pre', { attributes: { tabindex: '0' } }, last.text)),
    current.unanswered.length > 0 && h('div', { class: 'asked' },
      h('h3', {}, waiting ? 'Waiting for the agent' : 'Asked, but still unchanged'),
      ...current.unanswered.map((item) => row(
        item.place,
        item.comment,
        quiet('Ask again', () => post({ type: 'resend', threadId: item.id }), `resend:${item.id}`, 'Adds it to this message'),
        quiet('Drop', () => post({ type: 'discard', threadId: item.id }), `drop:${item.id}`, 'You no longer need this change'),
      ))),
  );
}

// --- On the right: the message, which is also where it is edited ---

function snippet(part: PartView & { kind: 'code' }, key: string): HTMLElement {
  return h('figure', {},
    h('figcaption', {}, part.title),
    h('div', { class: 'snippet scroll', key, attributes: { tabindex: '0', role: 'region', 'aria-label': part.title } },
      h('div', { class: 'lines' }, ...part.lines.map((line) =>
        h('div', { class: `line ${line.kind}` },
          h('code', {}, ...line.spans.map(([text, style]) => h('span', { class: style && `t-${style}` }, ...codeText(text)))))))));
}

function commentBox(item: RecapItem): HTMLElement {
  const key = `comment:${item.id}`;
  const comment = textarea(key, `Comment on ${item.title}`, typed(key, item.comment), (value) => {
    // Emptying it on the way to other words must not delete the draft.
    if (value.trim() !== '' || item.code) post({ type: 'comment', threadId: item.id, comment: value });
  });
  comment.placeholder = item.code ? 'Add a comment (optional)' : 'What should the agent change?';
  comment.addEventListener('blur', () => {
    if (comment.value.trim() !== '' || item.code) return;
    comment.value = state?.items.find(({ id }) => id === item.id)?.comment ?? item.comment;
  });
  return comment;
}

function ownCode(item: RecapItem, code: NonNullable<RecapItem['code']>): HTMLElement {
  const act = (type: 'switchMode' | 'editCode' | 'removeCode') => () => post({ type, threadId: item.id });
  const exact = item.mode === 'exact';
  const shown = proposedCode(code);
  shown.dataset['key'] = `own:${item.id}`;
  return h('div', { class: 'own-code' },
    h('div', { class: 'entry-head' },
      h('strong', {}, 'Your code'),
      h('span', { class: 'quiet' }, exact ? 'The agent uses it as written' : 'The agent may improve it'),
      h('span', { class: 'space' }),
      quiet(exact ? 'Allow changes' : 'Use as written', act('switchMode'), `mode:${item.id}`),
      item.canPropose && quiet('Edit', act('editCode'), `edit:${item.id}`),
      quiet('Remove', act('removeCode'), `nocode:${item.id}`)),
    shown);
}

/** One comment, as the agent gets it, with everything that can be done to it. */
function entry(item: RecapItem, number: number | null, parts: readonly PartView[]): HTMLElement {
  const act = (type: 'discard' | 'acknowledge' | 'open') => () => post({ type, threadId: item.id });
  const place = item.kind === 'file' ? 'whole file' : [item.title, item.place].filter(Boolean).join(' · ');
  const section = h('section', { attributes: { 'aria-label': `Comment on ${item.title}` } },
    h('div', { class: 'entry-head' },
      h('span', { class: 'badge' }, String(number ?? '')),
      h('code', { class: 'path' }, item.path),
      h('span', { class: 'quiet' }, place),
      h('span', { class: 'space' }),
      quiet('Go to code', act('open'), `open:${item.id}`),
      quiet('Send later', () => post({ type: 'hold', threadId: item.id, held: true }), `hold:${item.id}`,
        'Leaves it out of this message and keeps it for another one'),
      quiet('Delete', act('discard'), `discard:${item.id}`)),
    item.changed && h('div', { class: 'hint', attributes: { role: 'status' } },
      h('span', {}, 'The code changed after you wrote this.'),
      quiet('Keep comment', act('acknowledge'), `ack:${item.id}`)));

  // The changes the user proposes show the current code too, so it is not repeated.
  const changes = item.code?.length ? item.code : null;
  const before: HTMLElement[] = [];
  const after: HTMLElement[] = [];
  let commented = false;
  parts.forEach((part, index) => {
    if (part.kind === 'comment') commented = true;
    else if (part.kind === 'text') (commented ? after : before).push(h('p', { class: 'said' }, part.text));
    else if (part.kind === 'code' && part.role === 'outside') after.push(snippet(part, `code:${item.id}:${index}`));
    else if (part.kind === 'code' && !changes) before.push(snippet(part, `code:${item.id}:${index}`));
  });
  section.append(...before, commentBox(item), ...(item.code ? [ownCode(item, item.code)] : []), ...after);
  return section;
}

function sections(current: RecapState): HTMLElement[] {
  const all: HTMLElement[] = [];
  const { parts } = current;
  for (let start = 0; start < parts.length; ) {
    let end = start + 1;
    while (end < parts.length && parts[end]!.kind !== 'heading' && parts[end]!.kind !== 'closing') end += 1;
    const head = parts[start]!;
    const body = parts.slice(start + 1, end);
    start = end;
    if (head.kind === 'closing') all.push(h('section', { class: 'quiet' }, head.text));
    if (head.kind !== 'heading') continue;
    const item = current.items.find(({ id }) => id === head.threadId);
    if (item) all.push(entry(item, head.number, body));
    // The instructions are on the left, where they are written.
    for (const part of body) {
      if (part.kind !== 'list') continue;
      all.push(h('section', {},
        h('h3', {}, head.title),
        h('ul', {}, ...part.items.map(({ path, detail }) => h('li', {}, h('code', { class: 'path' }, path), detail)))));
    }
  }
  return all;
}

function messagePanel(current: RecapState): HTMLElement {
  const { message } = current;
  const sent = isFresh(current) && lastCard(current);
  if (sent) return sent;
  if (message === '') {
    return h('div', { class: 'nothing' },
      h('p', {}, 'Nothing to send yet.'),
      h('p', { class: 'quiet' }, 'Comment on a block or propose code, then come back here.'));
  }
  const view = (label: string, on: boolean) => {
    const item = button(label, () => {
      plain = on;
      render();
    }, { key: `view:${label}`, class: 'tab' });
    item.setAttribute('aria-pressed', String(plain === on));
    return item;
  };
  const shown = plain ? [h('section', {}, h('pre', {}, message))] : sections(current);
  if (!plain && !current.items.some((item) => !item.held)) {
    shown.unshift(h('section', { class: 'quiet' }, 'No comments in this message, only your instructions.'));
  }
  return h('div', { class: 'document' },
    h('div', { class: 'toolbar' },
      h('div', { class: 'tabs', attributes: { role: 'group', 'aria-label': 'How to show the message' } },
        view('Message', false), view('Plain text', true)),
      h('span', { class: 'space' }),
      quiet('Edit a copy', () => post({ type: 'openText' }), 'text', 'Opens the text in an editor tab. Changes there do not come back here.')),
    ...shown);
}

function render(): void {
  if (!state) return;
  const current = state;
  const leaving = current.items.filter((item) => !item.held);
  const empty = current.message === '';
  const open = app.querySelector<HTMLDetailsElement>('[data-key="last-text"]')?.open ?? false;
  const withCode = leaving.filter((item) => item.code).length;
  const summary = empty ? 'Nothing to send yet' : [
    leaving.length > 0 ? plural(leaving.length, 'comment') : 'Instructions only',
    withCode > 0 && `${withCode} with your code`,
  ].filter(Boolean).join(', ');
  swap(
    app,
    h('header', {}, h('div', { class: 'row' },
      h('h1', {}, 'Review and send'),
      h('span', { class: 'quiet' }, 'One message, to paste into the agent’s chat'))),
    h('main', { class: 'recap' },
      h('aside', { class: 'scroll', key: 'aside', attributes: { 'aria-label': 'About the message' } },
        instructions(current),
        options(current),
        later(current),
        !isFresh(current) && lastCard(current)),
      h('div', { class: 'outbox', attributes: { role: 'region', 'aria-label': 'Message for the agent' } },
        current.error !== null && h('div', { class: 'callout', attributes: { role: 'alert' } }, current.error),
        current.toReview > 0 && !empty && h('div', { class: 'callout' },
          h('span', {}, `You have not checked ${plural(current.toReview, 'block')} yet.`),
          h('span', { class: 'space' }),
          quiet('Continue review', () => post({ type: 'review' }), 'next')),
        messagePanel(current))),
    h('footer', { class: 'row' },
      h('span', { class: empty ? 'quiet' : 'count' }, summary),
      h('span', { class: 'space' }),
      button('Copy only', () => post({ type: 'copy' }), {
        key: 'copy', disabled: empty, title: 'Copies the message. Your comments stay here as drafts.',
      }),
      button('Copy and mark as sent', () => post({ type: 'send' }), {
        key: 'send', class: 'primary', shortcut: 'Ctrl+Enter', disabled: empty,
        title: 'Copies the message and starts a new round. You can undo it.',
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
