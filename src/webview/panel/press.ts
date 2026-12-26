import type { KeyAction } from '../../shared/shortcuts.ts';
import { focusKey } from '../common/dom.ts';
import { isHeld } from '../common/keys.ts';
import { activeBlock, entries, hasViews, inOld, page, partsOf, post, whole } from './page.ts';
import { currentPart } from './pieceCard.ts';
import { cardOf, goTo, isInSight, leaveUnseen, step } from './reading.ts';
import { followingView, hasPreview, refuse, show } from './views.ts';
import {
  cancelCode, closeLineComment, commentOnLines, continueCode, discardDraft, draftOf, fileDraft, finishCode, flush,
  openCode, openComment, openFileComment, undoLast, writeCode,
} from './writing.ts';

// What the shortcuts do.

/** What can also be done while the old code is in sight. */
const READING: ReadonlySet<KeyAction> = new Set(['previous', 'next', 'previousFile', 'nextFile', 'view', 'preview', 'recap']);

/** What needs an active block. */
const ABOUT_BLOCK: ReadonlySet<KeyAction> = new Set(['ok', 'comment', 'propose', 'revert', 'open', 'deleteDraft', 'write']);

/** What closes a block, and so is never done to one that is out of sight. */
const CLOSING: ReadonlySet<KeyAction> = new Set(['ok', 'revert']);

/** Runs a shortcut. VS Code has matched the keys, the same ones as in the editor. */
export function press(action: KeyAction): void {
  if (isHeld() && action !== 'previous' && action !== 'next') return;
  flush();
  leaveUnseen();
  const card = cardOf(page.activeId);
  // Something is being written further away: show it before it is closed.
  if (page.activeId && card && !isInSight(card) && CLOSING.has(action) && !inOld()) return goTo(page.activeId);
  const parts = partsOf(page.state?.file);
  // Ok and Revert are about all of a new file, whichever block is active.
  const block = activeBlock() ?? (page.activeId === null && parts.length > 0 && CLOSING.has(action) ? currentPart(parts) : undefined);
  const entry = block && entries.get(block.id);
  const open = block !== undefined && block.status !== 'ok';
  const comment = page.state?.file?.loose.find((thread) => thread.id === page.activeId);
  if (comment) {
    if (action === 'open' && comment.where?.canOpen) return post({ type: 'goToCode', threadId: comment.id });
    if (action === 'deleteDraft' && comment.state === 'draft') return post({ type: 'discard', threadId: comment.id });
    if (action === 'comment' && comment.state === 'draft') return void focusKey(`loose:${comment.id}`);
  }
  if (inOld() && !READING.has(action)) return refuse();
  if (page.activeId === null && !block && ABOUT_BLOCK.has(action) && !(document.activeElement instanceof HTMLTextAreaElement)) return post({ type: 'nothingActive' });
  switch (action) {
    case 'previous': return step(-1);
    case 'next': return step(1);
    case 'previousFile':
    case 'nextFile': return post({ type: action });
    case 'commentFile': return openFileComment();
    case 'view': return page.state?.file && hasViews(page.state.file) ? show(followingView(page.state.view), page.state.preview) : undefined;
    case 'preview': return page.state?.file && hasPreview(page.state.file) ? show(page.state.view, !page.state.preview) : undefined;
    case 'recap':
      if ((page.state?.drafts ?? 0) > 0) post({ type: 'recap' });
      return;
    case 'undo':
      if (!entry?.editor) undoLast();
      return;
    case 'deleteDraft': {
      // In the comment on the whole file, the key is about that one.
      const key = (document.activeElement as HTMLElement | null)?.dataset?.['key'];
      if (key?.startsWith('line:')) return closeLineComment(key.slice('line:'.length));
      const whole = key === 'comment-file';
      const about = whole && page.state?.file ? fileDraft(page.state.file) : undefined;
      if (about) post({ type: 'discard', threadId: about.id });
      else if (!whole && block && !entry?.editor && draftOf(block)) discardDraft(block);
      return;
    }
    case 'ok':
      if (open) post({ type: 'approve', blockId: block.id });
      return;
    case 'comment': {
      const chosen = whole.chooser.current();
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
