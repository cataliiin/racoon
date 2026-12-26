import type { ToPanel } from '../../shared/protocol.ts';
import { bringIntoView, focusKey, swap } from '../common/dom.ts';
import { reportFocus } from '../common/keys.ts';
import { wholes } from './blockCard.ts';
import { body, footer, header } from './frame.ts';
import { LineChooser } from './lines.ts';
import { receiveMedia } from './media.ts';
import { announce, app, assemble, entries, folds, inOld, lineEntries, page, partsOf, post } from './page.ts';
import { currentPart, pieceActions } from './pieceCard.ts';
import { press } from './press.ts';
import { cardOf, cardsInSight, goTo, placeTools, read, setActive } from './reading.ts';
import { visible } from './views.ts';
import {
  carryEntries, carryFileEntry, carryLineEntries, closeFileComment, closeLineComment, commentOnLines, draftOf, flush, forget,
  openCode, openFileComment, readCode,
} from './writing.ts';

// The page where one file is read: puts the parts together and follows what the extension sends.

/** Rebuilds the page and puts the focus, the selection and the scroll back. */
function render(): void {
  if (!page.state) return;
  const anchor = page.activeId ?? cardsInSight()[0]?.dataset['block'] ?? null;
  const offset = cardOf(anchor)?.getBoundingClientRect().top;
  const editors = [...entries.values()].flatMap(({ editor }) =>
    (editor ? [{ editor, focused: editor.focused, scroll: editor.scroll }] : []));
  swap(app, header(page.state, page.state.file), body(page.state), footer(page.state));
  for (const { editor, focused, scroll } of editors) editor.settle(scroll, focused);
  const card = cardOf(anchor);
  if (offset !== undefined && card) window.scrollBy(0, card.getBoundingClientRect().top - offset);
  placeTools();
  chooser.paint(page.hints.comment);
}

const chooser = new LineChooser(app, {
  // What is Ok, or only for reading, has no lines to choose.
  blocks: () => (inOld() ? [] : page.state?.file?.blocks ?? []),
  open: commentOnLines,
  activate: setActive,
  isPrimary: () => page.state?.file?.onePiece !== null,
});

assemble({ render, chooser, pieceActions });

window.addEventListener('message', (event: MessageEvent<ToPanel>) => {
  const { data } = event;
  if (data.type === 'hints') {
    page.hints = data.hints;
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
    const block = page.state?.file?.blocks.find(({ id }) => id === data.blockId);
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
  const texts = () => JSON.stringify([page.fileEntry?.comment, ...[...lineEntries].map(([id, { comment }]) => [id, comment]), ...[...entries.values()].map(({ comment }) => comment)]);
  const typed = texts();
  carryEntries(data.state);
  carryLineEntries(data.state);
  carryFileEntry(data.state.file);
  const next = visible(data.state);
  const changedFile = data.state.file?.path !== page.state?.file?.path;
  const before = changedFile ? [] : (page.state?.file?.blocks ?? []);
  page.state = data.state;
  const blocks = page.state.file?.blocks ?? [];
  if (changedFile) {
    page.openedDone = blocks.every((block) => block.status === 'ok');
    folds.clear();
    wholes.clear();
  }
  // A block that changed: stay with its new version, or at least nearby.
  const successor = (id: string | null): string | null => {
    // A draft that has just lost its block goes on without one.
    const drafted = before.find((block) => block.id === id)?.threads ?? [];
    const loose = page.state?.file?.loose.find((thread) => thread.id === id || drafted.some((other) => other.id === thread.id));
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
  if (page.activeId !== null || before.length === 0) page.activeId = successor(page.activeId);
  const parts = partsOf(page.state.file);
  // What has just become Ok folds away; the shortcuts go on with what is left.
  if (parts.some(({ id }) => id === page.activeId)) page.activeId = currentPart(parts).id;
  announce();
  if (next === page.rendered && typed === texts()) return;
  page.rendered = next;
  const reading = page.activeId;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.['key'];
  render();
  if (reading && page.activeId !== reading) {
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
    else if (page.activeId) goTo(page.activeId);
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = event.target as HTMLElement;
  if (target instanceof HTMLTextAreaElement) {
    if (event.key === 'Escape' && target.dataset['key'] === 'comment-file') {
      event.preventDefault();
      if (page.fileEntry?.comment === '') closeFileComment();
      if (page.activeId) goTo(page.activeId);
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
    if (event.key === 'Escape' && page.activeId) {
      event.preventDefault();
      const block = page.state?.file?.blocks.find((candidate) => candidate.id === page.activeId);
      const entry = block && entries.get(block.id);
      // An editor left without text would only take up space.
      if (block && entry && !draftOf(block) && entry.comment === '') {
        forget(block.id);
        render();
      }
      goTo(page.activeId);
    }
  }
});

reportFocus((on) => post({ type: 'focused', on }));

post({ type: 'ready' });
