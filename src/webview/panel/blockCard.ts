import type { CodeView } from '../../shared/codeView.ts';
import type { BlockView } from '../../shared/protocol.ts';
import { blockCode, plainCode } from '../common/code.ts';
import { button, h } from '../common/dom.ts';
import { cellParts } from './cell.ts';
import { changedWarning, commentOn, composer, droppedVersion, history, placeNotes, shownDraft } from './comments.ts';
import { announce, cancelled, folds, inOld, isFolded, page, post, render, REVERTS, STATUS } from './page.ts';
import { blockPreview } from './preview.ts';
import { setActive } from './reading.ts';
import { preview } from './views.ts';
import { draftOf, entryFor, openCode, openComment, PROPOSE } from './writing.ts';

// The card of one block.

/** Blocks shown whole although it is known what is new in them. */
export const wholes = new Set<string>();

/** Says why a block is back, and offers the rest of its change. */
export function newsRow({ id, news }: BlockView): HTMLElement | false {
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
export function codeOf(block: BlockView, view: CodeView): HTMLElement | false {
  const lines = wholes.has(block.id) || view === 'old' ? null : block.news?.lines;
  // New lines can only be told apart where the old ones are shown too.
  if (lines) return blockCode({ ...block, lines }, view === 'sideBySide' ? view : 'changes', true);
  if (block.preview && page.state?.preview) return blockPreview(block, view);
  return block.lines.length > 0 && blockCode(block, view);
}

export function blockCard(block: BlockView, position: string): HTMLElement {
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
        page.activeId = block.id;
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
    class: `block ${block.status}${block.id === page.activeId ? ' active' : ''}`,
    attributes: { 'data-block': block.id, ...(block.id === page.activeId && { 'aria-current': 'true' }), 'aria-label': `Block ${position.replace('/', ' of ')}, ${block.title}, ${text}` },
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
  if (page.state?.file?.whole && page.state.file.media) card.append(preview(page.state.file));
  const code = codeOf(block, page.state?.view ?? 'changes');
  const notes = placeNotes(block, code);
  if (code) card.append(code);
  if (block.cell) card.append(...cellParts(block.id, block.cell, page.state!.view));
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
            key: `ok:${block.id}`, shortcut: page.hints.ok, class: 'primary', title: 'I read it and it is fine; go to the next one',
          }),
      block.status !== 'ok' && !entry && button(commentOn(block), () => openComment(block), { key: `write:${block.id}`, shortcut: page.hints.comment }),
      block.status !== 'ok' && block.canPropose && !draft?.code && !entry?.editor &&
        button('Propose code', () => openCode(block), {
          key: `propose:${block.id}`, shortcut: page.hints.propose, title: PROPOSE,
        }),
      block.status !== 'ok' && block.revert !== null &&
        button(block.revert, () => post({ type: 'revert', blockId: block.id }), {
          key: `revert:${block.id}`, shortcut: page.hints.revert,
          title: `${REVERTS[block.change]} The block is then done. You can undo it.`,
        }),
      block.status !== 'ok' && block.edited && block.edited.before !== null &&
        button('Undo my edit', () => post({ type: 'withdraw', blockId: block.id }), { key: `withdraw:${block.id}` }),
      h('span', { class: 'space' }),
      block.canOpen && !entry?.editor && button('Open in editor', () => post({ type: 'open', blockId: block.id }), {
        key: `open:${block.id}`, shortcut: page.hints.open, class: 'link',
      }),
    ),
  );
  return card;
}
