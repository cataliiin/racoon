import path from 'node:path';
import * as vscode from 'vscode';
import { isOnePiece } from '../../core/blocks/onePiece.ts';
import { allBlocks, type Block } from '../../core/types.ts';
import type { Adopted } from '../../session/session.ts';
import type { OwnBlock } from '../../session/store.ts';
import { filterView } from '../../session/view/files.ts';
import { amountOf, finishedText, pieceWords, revertWords, titleOf } from '../../session/view/words.ts';
import type { App, Surface } from '../app.ts';
import { keyOf } from '../watch.ts';
import type { GoTo } from './goTo.ts';

/** Ok, putting code back, writing it to files, and taking all of these back. */
export function decideActions(app: App, { besidePanel, show }: GoTo) {
  /** Names what was taken back, which may be in another file. */
  function undone(what: string): void {
    void vscode.window.setStatusBarMessage(`$(discard) ${what}`, 5000);
  }

  function undoHint(): string {
    const key = app.shortcuts.hint('undo');
    return key && `${key} brings it back.`;
  }

  function isUnsaved(file: string): boolean {
    const target = keyOf(vscode.Uri.file(path.join(app.current!.repository.root, file)));
    return [...vscode.workspace.textDocuments, ...vscode.workspace.notebookDocuments].some(
      (document) => document.isDirty && keyOf(document.uri) === target,
    );
  }

  /** The user's code is in the file: say so and offer to tell the agent about it. */
  async function afterWriting({ complete, unread, block, own }: Adopted): Promise<void> {
    if (block) app.decisions.push({ path: block.path, id: block.id, own });
    const undo = 'Undo';
    const comment = 'Comment for the Agent';
    const answer = !complete
      ? await vscode.window.showWarningMessage(
          unread ? 'Your code is in the file, but the project could not be read after that, so the block still has to be read.'
            : 'Your code is in the file, but the block also holds other changes and still has to be read.', undo,
        )
      : block
        ? await vscode.window.showInformationMessage('Your code is in the file and marked Ok.', comment, undo)
        : await vscode.window.showInformationMessage(
            'Your code is in the file. It is the same as the old code, so the block left the list.', undo,
          );
    if (answer === undo) await undoEdit(own, block);
    if (!block || answer !== comment || !app.current) return;
    const target = app.current.findBlock(block.id);
    if (!target) return;
    await app.editors.open(target);
    await app.comments.write(target);
  }

  /** Asks first: the user's own code goes away. False when it can be tried again. */
  async function undoEdit(own: OwnBlock, block: Block | null): Promise<boolean> {
    const session = app.current;
    if (!session) return true;
    const restore = 'Restore Previous Code';
    const only = 'Keep My Code, Undo Ok';
    const name = block ? titleOf(block) : path.posix.basename(own.path);
    const outside = own.edit?.outside.length ?? 0;
    const answer = await vscode.window.showWarningMessage(
      `Go back to the code from before your edit of ${name}?`,
      {
        modal: true,
        detail: `Your edit will be removed from the file${outside > 0 ? ', with the changes you made elsewhere in it at the same time' : ''}. Comments stay.`,
      },
      restore,
      ...(block && session.status(block) === 'ok' ? [only] : []),
    );
    if (answer === only && block) session.withdrawApproval(block.id);
    if (answer !== restore) return answer === only;
    if (app.edits.active || isUnsaved(own.path)) {
      void vscode.window.showWarningMessage('The file has unsaved changes or a version you are still writing. Finish it, then undo again.');
      return false;
    }
    const result = await session.undoEdit(own);
    if (result === 'changed') {
      void vscode.window.showWarningMessage('The code has changed since your edit. Nothing was overwritten.');
    } else if (result === 'partly') {
      void vscode.window.showWarningMessage(
        'The block is back, but the file has changed since, so the changes you made elsewhere in it are still there.',
      );
    } else void vscode.window.setStatusBarMessage(`$(discard) ${name}: the code from before your edit is back.`, 5000);
    return true;
  }

  /** OK without going through the blocks, for changes the user trusts. */
  function approveAll(blocks: readonly Block[], where: string): void {
    if (!app.current) return;
    const { approved, drafted, undo } = app.current.approveAll(blocks);
    const kept = drafted.length === 0 ? ''
      : ` ${drafted.length === 1 ? 'A block with an unsent draft was' : `${drafted.length} blocks with unsent drafts were`} left as is.`;
    if (approved.length === 0) {
      void vscode.window.showInformationMessage(kept ? `Nothing was marked Ok.${kept}` : 'Everything here is Ok already.');
      return;
    }
    const count = amountOf(app.current, approved);
    const single = app.current.progress(blocks).total === 1;
    app.decisions.push({
      path: approved[0]!.path, id: approved[0]!.id,
      parts: { ids: approved.map(({ id }) => id), undo, ...(!single && { name: `${count} in ${where}` }) },
    });
    if (single && drafted.length === 0) return;
    void vscode.window
      .showInformationMessage(`${count} marked Ok in ${where}.${kept}`, 'Undo')
      .then((answer) => answer === 'Undo' && undo());
  }

  /** Everything in the Ok section is to be reviewed again. No file changes, so what was reverted stays so. */
  function undoAllOk(): void {
    const session = app.current;
    if (!session) return;
    const blocks = allBlocks(session.snapshot).filter((block) => session.status(block) === 'ok' && session.isShown(block.path));
    if (blocks.length === 0) return;
    session.withdrawAll(blocks);
    // As with many Oks at once, Alt+U must not take back something older.
    app.decisions.length = 0;
    const { total } = session.progress(blocks);
    const count = `${amountOf(session, blocks)} ${total === 1 ? 'is' : 'are'}`;
    const kept = session.reverted().length > 0 ? ' Reverted changes stay reverted.' : '';
    void vscode.window
      .showInformationMessage(`${count} to be reviewed again.${kept}`, 'Undo')
      .then((answer) => answer === 'Undo' && session.approveAll(blocks));
  }

  /** False when the user keeps the draft, or the code is not the one that was read. */
  async function approveOne(block: Block | undefined, blockId: string): Promise<boolean> {
    if (!app.current) return false;
    if (block && app.current.status(block) === 'draft') {
      const confirm = 'Ok and Delete Draft';
      const answer = await vscode.window.showWarningMessage(
        'This block has an unsent draft.',
        { modal: true, detail: 'Ok deletes the draft, so it will not reach the agent.' },
        confirm,
      );
      if (answer !== confirm) return false;
    }
    if (!app.current.approve(blockId)) {
      void vscode.window.showWarningMessage('The code has changed in the meantime. Read the new version.');
      return false;
    }
    if (block) app.decisions.push({ path: block.path, id: block.id });
    return true;
  }

  /** Goes on to the next block, or says that nothing is left. */
  async function afterOk(blockId: string, where: Surface): Promise<void> {
    if (!app.current) return;
    const next = app.current.nextToReview(blockId);
    if (next) await show(next, where);
    else if (where === 'editor') {
      const filter = filterView(app.current);
      void vscode.window.setStatusBarMessage(
        filter?.hidden ? `$(filter-filled) Nothing left in ${filter.label}. The filter hides ${filter.hidden} not Ok yet.`
        : app.current.drafts.length > 0 ? '$(check) Nothing left to read. Your drafts are ready to send.' : finishedText(app.current)?.replace('✓', '$(check)') ?? '',
        6000,
      );
    }
  }

  async function approve(blockId: string, where: Surface = 'panel'): Promise<void> {
    if (!app.current) return;
    const block = app.current.findBlock(blockId);
    const piece = block ? app.current.pieceOf(block) : [];
    const parts = block ? app.current.toApprove(block) : [];
    // Parts with a comment wait for the agent; Ok is about the rest, if there is any.
    if (block && piece.length > 1 && parts.length > 0) {
      const { approved, undo } = app.current.approveAll(parts);
      app.decisions.push({ path: block.path, id: block.id, parts: { ids: approved.map(({ id }) => id), undo } });
      const waiting = piece.filter((part) => app.current!.status(part) !== 'ok').length;
      if (waiting > 0) {
        void vscode.window.setStatusBarMessage(`$(check) The rest is Ok. ${waiting === 1 ? 'The block with your comment stays' : `The ${waiting} blocks with your app.comments stay`} open.`, 5000);
      }
    } else if (block && piece.length > 1) {
      // Only drafts are left, and Ok would delete them.
      void vscode.window.showInformationMessage('The blocks still open have your unsent comments. Send them, or delete them first.');
      return;
    } else {
      if (!await approveOne(block, blockId)) return;
    }
    await afterOk(blockId, where);
  }

  async function propose(blockId: string): Promise<void> {
    const block = app.current?.findBlock(blockId);
    if (block && app.current?.status(block) !== 'ok') await app.edits.start(block, besidePanel());
  }

  /** Writes code where the user reads: in the panel or in the editor. */
  async function editCode(blockId: string): Promise<void> {
    const block = app.current?.findBlock(blockId);
    if (block && app.surface === 'panel') await app.panel.writeCode(block.path, block.id);
    else await propose(blockId);
  }

  async function apply(threadId: string): Promise<void> {
    const thread = app.current?.drafts.find((draft) => draft.id === threadId);
    const block = thread && app.current?.blockOf(thread);
    if (!app.current || !thread) return;
    if (block) {
      if (isUnsaved(block.path)) {
        void vscode.window.showWarningMessage(
          'The file has unsaved changes in the editor. Save it, then apply again.',
        );
        return;
      }
    }
    const result = await app.current.apply(threadId, (adopted) => void afterWriting(adopted));
    if (result === 'applied' || result === 'review') return;
    const warnings = {
      changed: 'The code has changed since you wrote your version. Nothing was overwritten and your version is kept.',
      unsupported: 'Racoon can only write to regular UTF-8 text files. Your version is kept.',
      missing: 'There is no proposed code for this block anymore.',
    };
    void vscode.window.showWarningMessage(warnings[result]);
  }

  /** Puts the old code of a block back into the file. */
  async function revert(blockId: string, where: Surface = 'panel'): Promise<void> {
    const session = app.current;
    const block = session?.findBlock(blockId);
    if (!session || !block) return;
    const file = session.findFile(block.path);
    const piece = file && isOnePiece(file) ? pieceWords(file) : null;
    const { action, done } = piece ?? revertWords(session.isOwn(block));
    if (app.edits.active || isUnsaved(block.path)) {
      void vscode.window.showWarningMessage('The file has unsaved changes or a version you are still writing. Finish it, then try again.');
      return;
    }
    const drafts = session.pieceOf(block).flatMap((part) => session.threadsOf(part)).filter((thread) => thread.state === 'draft').length;
    if (drafts > 0) {
      const [it, comes] = drafts === 1 ? ['the draft', 'comes'] : ['the drafts', 'come'];
      const answer = await vscode.window.showWarningMessage(
        `This ${piece ? 'file' : 'block'} has ${drafts === 1 ? 'an unsent draft' : `${drafts} unsent drafts`}.`,
        { modal: true, detail: `“${action}” takes the ${piece ? 'file' : 'block'} out of the review, so ${it} will not reach the agent. If you undo it, ${it} ${comes} back.` },
        action,
      );
      if (answer !== action) return;
    }
    const position = allBlocks(session.snapshot).findIndex(({ id }) => id === blockId);
    const wholeFile = session.findFile(block.path)?.status === 'deleted';
    const result = piece ? await (file!.rewritten ? session.revertFile(block.path) : session.deleteNewFile(block.path)) : await session.revert(blockId);
    if (result !== 'reverted') {
      void vscode.window.showWarningMessage(result === 'changed'
        ? 'The code has changed in the meantime. Nothing was overwritten; read the new version.'
        : 'Racoon can only write to regular UTF-8 text files. Nothing was changed.');
      return;
    }
    const record = session.reverted(block.path).findLast((item) => piece || item.block.id === blockId);
    if (record) app.decisions.push({ path: block.path, id: record.id });
    if (record && (wholeFile || record.kind === 'deleted')) {
      // The file itself came or went, which may not be expected.
      void vscode.window
        .showInformationMessage(`${path.posix.basename(block.path)} is ${wholeFile ? 'back in the project' : 'deleted'}.`, 'Undo')
        .then((answer) => (answer === 'Undo' ? undoRevert(record.id) : undefined));
    } else void vscode.window.setStatusBarMessage(`$(discard) ${piece ? path.posix.basename(block.path) : titleOf(block)}: ${done.toLowerCase()}. ${undoHint() || 'Undo it from the Ok section.'}`, 5000);
    const next = session.nextToReview(Math.max(position, 0));
    if (next) await show(next, where);
  }

  /** False when it can be tried again. */
  async function undoRevert(id: string): Promise<boolean> {
    const session = app.current;
    const item = session?.reverted().find((other) => other.id === id);
    if (!session || !item) return true;
    if (app.edits.active || isUnsaved(item.block.path)) {
      void vscode.window.showWarningMessage('The file has unsaved changes or a version you are still writing. Finish it, then undo again.');
      return false;
    }
    if ((await session.undoRevert(id)) === 'changed') {
      void vscode.window.showWarningMessage(`${titleOf(item.block)}: the code around has changed since. Nothing was overwritten.`);
      return true;
    }
    void vscode.window.setStatusBarMessage(`$(redo) ${titleOf(item.block)}: the change is back, to be reviewed.`, 5000);
    return true;
  }

  /** Takes back the OK, or what led to it. */
  async function undo(blockId: string): Promise<void> {
    if (app.current?.reverted().some(({ id }) => id === blockId)) {
      await undoRevert(blockId);
      return;
    }
    const block = app.current?.findBlock(blockId);
    if (!app.current || !block) return;
    const own = app.current.ownOf(block);
    if (own?.edit) await undoEdit(own, block);
    else if (app.current.pieceStatus(block) === 'ok') app.current.withdrawAll(app.current.pieceOf(block));
    else app.current.withdrawApproval(block.id);
  }

  /** Takes back the latest decision that still stands, and goes back to its block. */
  async function undoLast(where: Surface = 'panel'): Promise<void> {
    const session = app.current;
    if (!session) return;
    for (let last = app.decisions.pop(); last; last = app.decisions.pop()) {
      const { path: file, id, own, thread, parts } = last;
      if (thread) {
        if (!session.restoreDraft(thread)) continue;
        const about = session.blockOf(thread);
        undone(`${thread.track.label ?? path.posix.basename(file)}: ${thread.state === 'draft' ? 'your draft is back' : 'your request is open again'}.`);
        if (about) await show(about, where, thread);
        else await app.panel.open(thread.track.path, thread.id);
        return;
      }
      const blocks = () => session.findFile(file)?.blocks ?? [];
      if (parts) {
        const still = blocks().find((block) => parts.ids.includes(block.id) && session.status(block) === 'ok');
        if (!still) continue;
        parts.undo();
        undone(parts.name ? `${parts.name}: no longer Ok.` : `${path.posix.basename(file)}: no longer Ok.`);
        await show(still, where);
        return;
      }
      const gone = session.reverted(file).find((item) => item.id === id);
      if (gone) {
        if (!await undoRevert(id)) {
          app.decisions.push(last);
          return;
        }
        const back = blocks().find((block) => block.id === gone.block.id) ?? blocks()[0];
        if (back) await show(back, where);
        return;
      }
      const block = blocks().find((candidate) =>
        own ? session.ownOf(candidate) === own : candidate.id === id && session.status(candidate) === 'ok');
      if (!block) continue;
      await show(block, where);
      if (own?.edit) {
        if (!await undoEdit(own, block)) app.decisions.push(last);
        return;
      }
      // Only the Ok: what the user wrote in the block is another decision.
      session.withdrawApproval(block.id);
      undone(`${titleOf(block)}: no longer Ok.`);
      return;
    }
    void vscode.window.setStatusBarMessage('There is nothing to undo.', 3000);
  }

  /** Deletes a draft, or closes a request. In Review and Send there is no key to undo it with. */
  function discard(threadId: string, offerUndo = false): void {
    const session = app.current;
    const thread = session?.discard(threadId);
    if (!session || !thread) return;
    const what = thread.state === 'draft' ? 'Draft deleted.' : 'Request marked as done.';
    if (offerUndo) {
      void vscode.window.showInformationMessage(what, 'Undo').then((answer) => {
        if (answer === 'Undo' && !session.restoreDraft(thread)) {
          void vscode.window.showWarningMessage('It could not come back: there is a newer draft in the same place.');
        }
      });
      return;
    }
    app.decisions.push({ path: thread.track.path, id: thread.id, thread });
    void vscode.window.setStatusBarMessage(`$(${thread.state === 'draft' ? 'trash' : 'check'}) ${what} ${undoHint()}`, 5000);
  }

  return {
    afterWriting, approveAll, undoAllOk, approve, propose, editCode, apply, revert, undoRevert, undo, undoLast, discard,
  };
}

export type DecideActions = ReturnType<typeof decideActions>;
