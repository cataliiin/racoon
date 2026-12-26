import type { BlockView, Status } from '../../shared/protocol.ts';
import { plainCode } from '../common/code.ts';
import { button, h } from '../common/dom.ts';
import { codeOf, newsRow } from './blockCard.ts';
import { changedWarning, commentOn, composer, droppedVersion, history, placeNotes, shownDraft } from './comments.ts';
import { cancelled, entries, folds, inOld, isFolded, page, PARTS, post, render, STATUS } from './page.ts';
import { setActive } from './reading.ts';
import { draftOf, entryFor, openCode, openComment, PROPOSE } from './writing.ts';

// The card of a new or rewritten file: one card, with a part for each block.

/** The part the shortcuts are about: the one last clicked, or the first in sight. */
export function currentPart(parts: readonly BlockView[]): BlockView {
  const shown = parts.filter((part) => !isFolded(part));
  return shown.find(({ id }) => id === page.activeId) ?? shown[0] ?? parts[0]!;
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
    !entry && button(commentOn(part), () => openComment(part), { key: `write:${id}`, shortcut: page.hints.comment }),
    part.canPropose && !draftOf(part)?.code && !entry?.editor && button('Propose code', () => openCode(part), {
      key: `propose:${id}`, shortcut: page.hints.propose, title: PROPOSE,
    }),
    part.edited && part.edited.before !== null &&
      button('Undo my edit', () => post({ type: 'withdraw', blockId: id }), { key: `unedit:${id}` }),
  ].filter((item) => item instanceof HTMLElement);
}

/** One row for the whole file. What is about a block is on the block itself. */
export function pieceActions(parts: readonly BlockView[]): HTMLElement {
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
        key: 'ok:file', shortcut: page.hints.ok, class: 'primary',
        title: rest ? 'The blocks without a comment are fine; those with one stay open' : 'I read the file and it is fine; go to the next one',
      }),
    ...(parts.length === 1 ? partButtons(part) : []),
    h('span', { class: 'space' }),
    open.length > 0 && revert &&
      button(revert, () => post({ type: 'revert', blockId: id }), {
        key: 'revert:file', shortcut: page.hints.revert, class: 'link', title: page.state?.file?.onePiece === 'rewritten' ? 'Puts the old version of the file back. You can undo it.' : 'Takes the new file out of the project. You can undo it.',
      }),
    part.canOpen && !entries.get(id)?.editor && button('Open in editor', () => post({ type: 'open', blockId: id }), {
      key: 'open:file', shortcut: page.hints.open, class: 'link',
    }));
}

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
  const view = page.state?.file?.onePiece === 'rewritten' ? page.state.view : 'new';
  const { id } = part;
  const active = id === page.activeId;
  // Its room is always there: nothing covers the code, and nothing moves it.
  const bar = !isOnly && h('div', { class: 'part-bar' },
    h('span', { class: 'title', title: part.title }, part.title),
    part.status !== 'needs_review' && h('span', { class: 'quiet' }, STATUS[part.status]),
    h('span', { class: 'space' }),
    ...partButtons(part));
  const code = codeOf(part, view);
  const rest = placeNotes(part, code);
  const element = h('section', {
    class: `file-part ${part.status}${active ? ' active' : ''}${isOnly ? ' only' : ''}`,
    attributes: { 'data-block': id, 'aria-label': `${part.title}, ${STATUS[part.status]}` },
  },
  bar,
  newsRow(part),
  part.note && h('p', { class: 'note' }, part.note),
  code);
  element.addEventListener('focusin', () => setActive(id));
  element.addEventListener('mousedown', () => setActive(id));
  return { element, notes: partNotes(part, rest) };
}

/** A new or rewritten file, read from top to bottom, with the comments between its parts. */
export function pieceCard(parts: readonly BlockView[]): HTMLElement {
  const status = pieceStatus(parts);
  const shown = parts.filter((part) => !isFolded(part));
  const settled = parts.filter((part) => part.status === 'ok');
  const partial = status !== 'ok' && settled.length > 0;
  const [added, removed] = [parts.reduce((sum, part) => sum + part.added, 0), parts.reduce((sum, part) => sum + part.removed, 0)];
  const isNew = page.state?.file?.onePiece !== 'rewritten';
  const name = isNew ? 'New file' : 'Rewritten file';
  const toggle = () => {
    folds.set(PARTS, !(folds.get(PARTS) ?? page.openedDone));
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
    class: `block piece ${isNew ? 'new' : 'rewritten'} ${status}${page.activeId === null || parts.some(({ id }) => id === page.activeId) ? ' active' : ''}`,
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
