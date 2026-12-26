import * as vscode from 'vscode';
import { type Block, wholeBlock } from '../core/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { type KeyAction, SHORTCUTS } from '../shared/shortcuts.ts';
import type { DecideActions } from './actions/decide.ts';
import type { GoTo } from './actions/goTo.ts';
import type { MessageActions } from './actions/message.ts';
import type { RowActions } from './actions/rows.ts';
import { type App, UNFINISHED } from './app.ts';
import type { ShownComment } from './editor/editorComments.ts';
import { fitsEditor } from './editor/editorReview.ts';
import { pickFilter } from './list/categoryPicker.ts';
import type { Layout, Node } from './list/changesView.ts';
import { turn } from './settings.ts';

interface Startup {
  setLayout(next: Layout): Promise<void>;
  pickScope(): Promise<void>;
  /** Reads the project again, or for the first time. */
  refresh(): Promise<void>;
  copyAllowCommand(): Promise<void>;
}

/** Everything VS Code can run: from menus, buttons, shortcuts and the Command Palette. */
export function registerCommands(
  app: App, goTo: GoTo, decide: DecideActions, message: MessageActions, list: RowActions, startup: Startup,
): vscode.Disposable[] {
  /** Runs an editor command on the block it was given or on the one at the cursor. */
  function onBlock(run: (block: Block, session: ReviewSession) => unknown) {
    return async (argument?: unknown) => {
      const block = app.editors.target(argument);
      if (block && app.current) await run(block, app.current);
      else void vscode.window.setStatusBarMessage('Put the cursor in a block first.', 4000);
    };
  }

  /** Like `onBlock`, for what makes no sense on a version still being written. */
  function onFinished(run: (block: Block, session: ReviewSession) => unknown) {
    return onBlock((block, session) => {
      if (!app.editors.isWriting(block)) return run(block, session);
      void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
      return undefined;
    });
  }

  /** Like `onFinished`, for what questions the code: not on a block that is OK. */
  function onOpen(run: (block: Block, session: ReviewSession) => unknown) {
    return onBlock((block, session) => {
      if (session.status(block) !== 'ok' || app.editors.isWriting(block)) return run(block, session);
      void vscode.window.setStatusBarMessage('This code is Ok. Undo the Ok first.', 4000);
      return undefined;
    });
  }

  const commentOnBlock = onOpen(async (block) => {
    if (app.editors.isWriting(block)) {
      void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
      return;
    }
    await app.editors.open(block);
    await app.comments.write(block);
  });

  async function commentOnLines({ document, selection: { start, end } }: vscode.TextEditor): Promise<void> {
    // A selection of whole lines ends at the start of the next one.
    const last = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
    const block = app.editors.linesAt(document, start.line, last)?.block;
    if (block && app.editors.isWriting(block)) void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
    else if (block && app.current?.status(block) === 'ok') void vscode.window.setStatusBarMessage('This code is Ok. Undo the Ok first.', 4000);
    else await app.comments.writeOnLines(document, start.line, last);
  }

  function filter(): void {
    if (app.current) pickFilter(app.current, (id) => app.categoriesPage.open(id));
  }

  type CommentItem = vscode.CommentThread | ShownComment;
  function onThread(run: (threadId: string) => unknown) {
    return async (item: CommentItem) => {
      const id = app.comments.threadIdOf(item);
      if (id) await run(id);
    };
  }

  /** For the comments that have a row of their own in the list. */
  function onRows(run: (threadId: string) => unknown) {
    return async (node?: Node, selected?: Node[]) => {
      for (const row of list.rowsOf('open', node, selected)) if (row.kind === 'comment') await run(row.thread.id);
    };
  }

  /** A command with a shortcut that also works in the panel, where the page knows what it is about. */
  function shared(action: KeyAction, run: (...args: never[]) => unknown): vscode.Disposable {
    return command(SHORTCUTS[action], (...args: never[]) =>
      args.length === 0 && app.panel.focused ? app.panel.press(action) : run(...args));
  }

  /** Runs a command and tells the user when it fails, instead of failing silently. */
  function command(id: string, run: (...args: never[]) => unknown): vscode.Disposable {
    return vscode.commands.registerCommand(id, async (...args: never[]) => {
      try {
        await run(...args);
      } catch (error) {
        void vscode.window.showErrorMessage(`Racoon: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  return [
    command('racoon.open', async (file: string, blockId?: string) => {
      const block = blockId === undefined ? undefined : app.current?.findBlock(blockId);
      const thread = blockId === undefined ? undefined : app.current?.findThread(blockId);
      if (block) await goTo.show(block);
      else if (thread && app.current?.blockOf(thread)) await goTo.goToCode(thread.id);
      else await app.panel.open(file, blockId);
    }),
    command('racoon.useEditor', () => goTo.setSurface('editor')),
    command('racoon.usePanel', () => goTo.setSurface('panel')),
    shared('nextFile', () => app.editors.stepFile(1)),
    shared('previousFile', () => app.editors.stepFile(-1)),
    shared('next', (from?: unknown) => goTo.step(1, from)),
    shared('previous', (from?: unknown) => goTo.step(-1, from)),
    command(SHORTCUTS.marks, async () => {
      const shown = await app.editors.toggleMarks();
      const key = app.shortcuts.hint('marks');
      void vscode.window.setStatusBarMessage(shown
        ? '$(eye) Blocks are shown in every changed file.'
        : `$(eye-closed) Blocks are shown only in files you open from Racoon.${key && ` ${key} shows them everywhere.`}`, 5000);
    }),
    command('racoon.goToBlock', goTo.goToBlock),
    shared('ok', onFinished((block) => decide.approve(block.id, 'editor'))),
    shared('revert', onOpen((block) => decide.revert(block.id, 'editor'))),
    command('racoon.undoRevert', (item: Node | string) =>
      decide.undoRevert(typeof item === 'string' ? item : item.kind === 'reverted' ? item.item.id : '')),
    ...(['change', 'own'] as const).map((change) =>
      command(`racoon.revert.${change}`, async (node?: Node) => {
        // From the list, or from the menu of the editor.
        if (node?.kind === 'block') await decide.revert(node.block.id, app.surface);
        else await vscode.commands.executeCommand('racoon.block.revert');
      })),
    shared('undo', async (argument?: unknown) => {
      if (typeof argument !== 'string') {
        const here = app.editors.target(undefined);
        if (!here || !app.editors.isWriting(here)) return decide.undoLast('editor');
      }
      await onFinished((block) => decide.undo(block.id))(argument);
    }),
    shared('deleteDraft', onFinished((block, session) => {
      const draft = session.draftOf(block) ?? session.threadsOf(block).find((thread) => thread.state === 'draft');
      if (draft) decide.discard(draft.id);
    })),
    shared('comment', async (argument?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const here = typeof argument === 'string' || !editor || !app.editors.isMarked(editor.document.uri) || !app.editors.fileOf(editor.document.uri) ? null : editor;
      // What is selected is what the comment is about; between blocks, the line of the cursor.
      if (here && (!here.selection.isEmpty || !app.editors.target(undefined))) await commentOnLines(here);
      else await commentOnBlock(argument);
    }),
    shared('propose', onOpen((block) => app.edits.start(block))),
    shared('done', () => app.edits.propose()),
    shared('write', () => app.edits.write()),
    shared('cancel', () => app.edits.cancel()),
    command('racoon.write.elsewhere', () => app.edits.showElsewhere()),
    command('racoon.block.open', () => app.panel.press('open')),
    command(SHORTCUTS.view, () => app.panel.press('view')),
    command(SHORTCUTS.preview, () => app.panel.press('preview')),
    command('racoon.block.compare', onBlock(async (block, session) => {
      if (session.findFile(block.path)?.status === 'added') {
        void vscode.window.setStatusBarMessage('This file is new; there is no old version.', 4000);
      } else await app.editors.compare(block);
    })),
    shared('commentFile', async (argument?: Node | vscode.Uri) => {
      const editor = vscode.window.activeTextEditor;
      const name =
        argument && 'kind' in argument ? argument.path : editor && app.editors.fileOf(editor.document.uri)?.path;
      const file = name === undefined ? undefined : app.current?.findFile(name);
      if (!file) {
        void vscode.window.showInformationMessage('Open a file from the list first.');
        return;
      }
      if (app.current?.isFileOk(file.path) && !app.current.fileThreads(file.path).some((thread) => thread.state === 'draft')) {
        void vscode.window.setStatusBarMessage('This file is Ok. Undo the Ok first.', 4000);
        return;
      }
      const inEditor = editor && app.editors.fileOf(editor.document.uri) === file;
      if (!fitsEditor(file) || wholeBlock(file) || (app.surface === 'panel' && !inEditor)) {
        await app.panel.commentOnFile(file.path);
        return;
      }
      if (inEditor) app.editors.mark(editor.document.uri);
      else {
        const uri = app.editors.uriOf(file.path);
        await app.editors.show(uri, () => vscode.window.showTextDocument(uri));
      }
      await app.comments.writeOnFile(file.path);
    }),
    command('racoon.comment.create', (reply: vscode.CommentReply) => app.comments.create(reply)),
    command('racoon.comment.save', (comment: ShownComment) => app.comments.save(comment)),
    command('racoon.comment.cancel', (comment: ShownComment) => app.comments.cancel(comment)),
    command('racoon.comment.edit', onThread((id) => {
      const draft = app.current?.drafts.find((thread) => thread.id === id);
      if (draft) app.comments.edit(draft);
    })),
    command('racoon.comment.delete', onThread(decide.discard)),
    command('racoon.list.discard', onRows((id) => decide.discard(id))),
    command('racoon.list.done', onRows((id) => decide.discard(id))),
    command('racoon.list.resend', onRows((id) => app.current?.resend(id))),
    command('racoon.list.goToCode', onRows(goTo.goToCode)),
    command('racoon.comment.dismiss', onThread(decide.discard)),
    command('racoon.comment.resend', onThread((id) => app.current?.resend(id))),
    command('racoon.comment.editCode', onThread(async (id) => {
      const draft = app.current?.drafts.find((thread) => thread.id === id);
      const block = draft && app.current?.blockOf(draft);
      if (block) await app.edits.start(block);
    })),
    command('racoon.comment.apply', onThread((id) => decide.apply(id))),
    command('racoon.withdraw', async (node: Node) => {
      if (node.kind === 'block') await decide.undo(node.block.id);
    }),
    command('racoon.list.ok', (node?: Node, selected?: Node[]) => {
      const rows = list.rowsOf('open', node, selected);
      if (rows.length > 0) decide.approveAll(list.blocksOf(rows), list.nameOf(rows));
    }),
    command('racoon.list.undo', async (node?: Node, selected?: Node[]) => {
      const rows = list.rowsOf('ok', node, selected);
      app.current?.withdrawAll(list.blocksOf(rows));
      for (const row of rows) if (row.kind === 'reverted') await decide.undoRevert(row.item.id);
    }),
    command('racoon.list.undoAll', decide.undoAllOk),
    command('racoon.list.openFile', async (node: Node) => {
      if (app.current?.findFile(node.path)?.status === 'deleted') {
        await app.panel.open(node.path);
        return;
      }
      const uri = app.editors.uriOf(node.path);
      await app.editors.show(uri, () => vscode.commands.executeCommand('vscode.open', uri));
    }),
    command('racoon.ignore', (node?: Node, selected?: Node[]) => list.ignore(list.rowsOf('open', node, selected))),
    command('racoon.stopIgnoring', (node?: Node, selected?: Node[]) => list.stopIgnoring(list.rowsOf('ignored', node, selected))),
    command('racoon.editIgnoreRules', () => list.editRules()),
    command('racoon.filter', filter),
    command('racoon.filter.change', filter),
    command('racoon.clearFilter', () => app.current?.setFilter([])),
    command('racoon.editCategories', () => app.categoriesPage.open()),
    command('racoon.addToCategory', (node?: Node, selected?: Node[]) =>
      list.addRowsToCategory(list.rowsOf(node?.part ?? 'open', node, selected))),
    command('racoon.openIgnored', async (node: Node) => {
      const file = app.current?.ignored.find((each) => each.path === node.path);
      if (file) await app.editors.showChanges(file);
    }),
    command('racoon.showRaccoon', () => turn('showRaccoon', true)),
    command('racoon.hideRaccoon', () => turn('showRaccoon', false)),
    command('racoon.viewAsTree', () => startup.setLayout('tree')),
    command('racoon.viewAsList', () => startup.setLayout('list')),
    command('racoon.showBlocksInList', () => turn('blocksInList', true)),
    command('racoon.hideBlocksInList', () => turn('blocksInList', false)),
    command('racoon.send', () => (app.recap.focused ? app.recap.press('send') : message.send())),
    command('racoon.settings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${app.context.extension.id}`)),
    command('racoon.shortcuts', () => vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', `@ext:${app.context.extension.id}`)),
    shared('recap', message.recap),
    command('racoon.pickScope', startup.pickScope),
    command('racoon.copyAllowCommand', startup.copyAllowCommand),
    command('racoon.refresh', startup.refresh),
  ];
}
