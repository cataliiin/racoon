import path from 'node:path';
import * as vscode from 'vscode';
import { isNotebook } from '../../core/formats/notebook.ts';
import type { Block, Thread } from '../../core/types.ts';
import { filterView, listedPaths } from '../../session/view/files.ts';
import { partOf, titleOf } from '../../session/view/words.ts';
import type { App, Surface } from '../app.ts';
import { fitsEditor, STATUS } from '../editor/editorReview.ts';

/** Leads to blocks, comments and files, in the panel or in editors. */
export function goToActions(app: App) {
  /** Where files opened from the panel go. */
  function besidePanel(): vscode.ViewColumn {
    const place = vscode.workspace.getConfiguration('racoon').get('openInEditor');
    return place === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
  }

  /**
   * Shows a block; what an editor cannot show, such as a deleted file, goes to the panel.
   * @param thread a comment on some lines of the block, to go to them
   */
  async function show(block: Block, where = app.surface, thread?: Thread): Promise<void> {
    app.current?.visit(block.id);
    const lines = thread?.lines ? app.current?.linesOf(thread) ?? null : null;
    if (where === 'editor' && block.kind === 'code' && fitsEditor(app.current?.findFile(block.path))) {
      await app.editors.open(block, undefined, lines && lines.count > 0 ? app.editors.rangeOfLines(block.path, block, lines) : null);
    } else {
      await app.panel.open(block.path, block.id, thread?.lines && thread.id);
    }
  }

  /** Where to start when nothing is left to review. */
  function firstShown(): Block | undefined {
    const session = app.current;
    return session?.snapshot.files.find((file) => session.isShown(file.path) && file.blocks.length > 0)?.blocks[0];
  }

  async function setSurface(next: Surface): Promise<void> {
    const here = app.editors.target(undefined);
    app.surface = next;
    void vscode.commands.executeCommand('setContext', 'racoon.surface', app.surface);
    await app.context.workspaceState.update('surface', app.surface);
    const block = here ?? app.current?.nextToReview() ?? firstShown();
    if (block) await show(block);
  }

  /** Opens a notebook as one, at the cell of a block. False when VS Code cannot. */
  async function openCell(block: Block): Promise<boolean> {
    const uri = app.editors.uriOf(block.path);
    const at = /^Cell (\d+)$/.exec(block.label ?? '')?.[1];
    try {
      const document = await vscode.workspace.openNotebookDocument(uri);
      const range = at && new vscode.NotebookRange(Number(at) - 1, Number(at));
      const editor = await vscode.window.showNotebookDocument(document, { viewColumn: besidePanel(), preview: true });
      if (range) {
        // A notebook that is still opening goes back to its first cell, and nothing tells when it is done.
        for (let quiet = 0, tries = 0; quiet < 5 && tries < 20; tries++) {
          if (editor.selection.start !== range.start) {
            quiet = 0;
            editor.selection = range;
            editor.revealRange(range, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
          } else quiet++;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /** A list of all the blocks, to jump to any of them. */
  async function goToBlock(): Promise<void> {
    const session = app.current;
    if (!session) return;
    const here = app.editors.target(undefined)?.id;
    const items = listedPaths(session).flatMap((file): (vscode.QuickPickItem & { block?: Block })[] => {
      const blocks = session.findFile(file)?.blocks ?? [];
      return blocks.length === 0 ? [] : [
        { label: file, kind: vscode.QuickPickItemKind.Separator },
        ...blocks.map((block) => {
          const { icon, text } = STATUS[session.status(block)];
          return { label: `$(${icon}) ${titleOf(block)}`, description: [partOf(block), session.isOwn(block) ? `${text}, edited by you` : text].filter(Boolean).join(' · '), block };
        }),
      ];
    });
    const pick = vscode.window.createQuickPick<vscode.QuickPickItem & { block?: Block }>();
    pick.items = items;
    pick.placeholder = 'Go to a block';
    pick.activeItems = pick.items.filter((item) => item.block && item.block.id === here);
    pick.onDidAccept(() => {
      const block = pick.selectedItems[0]?.block;
      pick.hide();
      const now = block && session.findBlock(block.id);
      if (now) void show(now);
    });
    pick.onDidHide(() => pick.dispose());
    pick.show();
  }

  async function step(by: 1 | -1, from: unknown): Promise<void> {
    const here = app.editors.target(undefined)?.id;
    if (by === -1 || !await nextAnswer(typeof from === 'string' ? from : here ?? null, 'editor')) await app.editors.step(by, from);
    // A click on an arrow may take the keyboard away from the code.
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }

  function reading(blockId: string): void {
    const path = app.current?.findBlock(blockId)?.path ?? app.current?.reverted().find(({ id }) => id === blockId)?.block.path ??
      app.current?.looseThreads().find(({ id }) => id === blockId)?.track.path;
    if (path) app.follow({ path, blockId });
  }

  async function nextAnswer(after: string | null, where: Surface = 'panel'): Promise<boolean> {
    const next = app.current?.nextAnswer(after ?? undefined);
    if (next) await show(next, where);
    return next !== undefined;
  }

  /** Goes to where the code of a comment is now, in the review or only in the file. */
  async function goToCode(threadId: string): Promise<void> {
    const session = app.current;
    const thread = session?.findThread(threadId);
    if (!session || !thread) return;
    const block = session.blockOf(thread);
    if (block) {
      await show(block, app.surface, thread);
      return;
    }
    const where = session.whereabouts(thread);
    if (!where?.present) {
      await app.panel.open(thread.track.path, thread.id);
      return;
    }
    const uri = app.editors.uriOf(thread.track.path);
    const at = where.line === null ? undefined : new vscode.Range(where.line - 1, 0, where.line - 1, 0);
    await app.editors.show(uri, () => vscode.commands.executeCommand('vscode.open', uri, {
      viewColumn: besidePanel(), preview: true, ...(at && { selection: at }),
    }));
  }

  async function openFile(blockId: string): Promise<void> {
    const gone = app.current?.reverted().find(({ id }) => id === blockId);
    if (app.current && gone && gone.kind !== 'deleted') {
      const uri = app.editors.uriOf(gone.block.path);
      await app.editors.show(uri, () => vscode.window.showTextDocument(uri, {
        viewColumn: besidePanel(), preview: true, selection: new vscode.Range(gone.line, 0, gone.line, 0),
      }));
      return;
    }
    const block = app.current?.findBlock(blockId);
    if (!app.current || !block) return;
    if (isNotebook(block.path) && await openCell(block)) return;
    if (block.kind === 'code' && fitsEditor(app.current.findFile(block.path))) {
      await app.editors.open(block, besidePanel());
      return;
    }
    const uri = vscode.Uri.file(path.join(app.current.repository.root, block.path));
    const first = block.lines.find((line) => line.kind === 'added')?.newNo ?? block.newStart;
    const line = Math.max(0, first - 1);
    try {
      // `vscode.open` also handles images and other binary files.
      await vscode.commands.executeCommand('vscode.open', uri, {
        viewColumn: besidePanel(),
        preview: true,
        selection: new vscode.Range(line, 0, line, 0),
      });
    } catch (error) {
      void vscode.window.showErrorMessage(`The file could not be opened: ${String(error)}`);
    }
  }

  async function openThread(thread: Thread): Promise<void> {
    if (thread.track.kind === 'file') await app.panel.open(thread.track.path);
    else await goToCode(thread.id);
  }

  async function review(): Promise<void> {
    await app.current?.refresh();
    // From here the whole review is meant, not only the kinds of files looked at last.
    if (app.current && !app.current.nextToReview() && filterView(app.current)?.hidden) app.current.setFilter([]);
    const next = app.current?.nextToReview() ?? firstShown();
    if (next) await show(next);
    else void vscode.window.showInformationMessage('There is nothing to review.');
  }

  return {
    besidePanel, show, setSurface, goToBlock, step, reading, nextAnswer, goToCode, openFile, openThread, review,
  };
}

export type GoTo = ReturnType<typeof goToActions>;
