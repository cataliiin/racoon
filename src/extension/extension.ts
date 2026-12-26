import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import { isOnePiece } from '../core/diff/onePiece.ts';
import { isNotebook } from '../core/formats/notebook.ts';
import { allBlocks, type Block, type Thread, wholeBlock } from '../core/types.ts';
import { findRepository, hasGitFolder, safeDirectoryCommand } from '../git/history.ts';
import { useParsers } from '../parsers/parsers.ts';
import { Categories, type Category, CATEGORY_FILE, OTHER } from '../session/rules/categories.ts';
import { type Ignorable, IgnoreRules } from '../session/rules/ignoreRules.ts';
import { type Adopted, ReviewSession } from '../session/session.ts';
import { type OwnBlock, Store } from '../session/store.ts';
import { filterView, listedPaths } from '../session/view/files.ts';
import { amountOf, finishedText, partOf, pieceWords, requestsText, revertWords, titleOf } from '../session/view/words.ts';
import { type KeyAction, SHORTCUTS } from '../shared/shortcuts.ts';
import { CodeEdits } from './editor/codeEdits.ts';
import { EditorComments, type ShownComment } from './editor/editorComments.ts';
import { EditorReview, fitsEditor, STATUS } from './editor/editorReview.ts';
import { addToCategory, pickFilter } from './list/categoryPicker.ts';
import { CHANGES_VIEW_ID, ChangesProvider, IGNORED_VIEW_ID, type Layout, type Node, OK_VIEW_ID, type Part, type Place, rowColors } from './list/changesView.ts';
import { pickScope } from './list/scopePicker.ts';
import { CategoriesPage } from './pages/categoriesPage.ts';
import { ReviewPanel } from './pages/panel.ts';
import { RACCOON_VIEW_ID, RaccoonView, setRaccoon } from './pages/raccoonView.ts';
import { RecapPage } from './pages/recapPage.ts';
import { Shortcuts } from './shortcuts.ts';
import { keyOf, watch } from './watch.ts';

export interface RacoonApi {
  readonly changesView: vscode.TreeView<Node>;
  readonly okView: vscode.TreeView<Node>;
  readonly ignoredView: vscode.TreeView<Node>;
  readonly panel: ReviewPanel;
  readonly recap: RecapPage;
  readonly raccoon: RaccoonView;
  readonly categories: CategoriesPage;
  readonly editors: EditorReview;
  readonly edits: CodeEdits;
  /** Resolves when the project has been read for the first time. */
  readonly started: Promise<void>;
  session(): ReviewSession | null;
}

/** Where blocks are read: in Racoon's own page or in normal editors. */
type Surface = 'panel' | 'editor';

const UNFINISHED = 'Finish your version first: propose it, write it to the file or cancel it.';

let current: ReviewSession | null = null;

/** Something Undo can take back after the user has moved on to another block. */
interface Decision {
  readonly path: string;
  /** Of the block, or of the record when its old code was put back. */
  readonly id: string;
  /** Set when the user wrote the code. */
  readonly own?: OwnBlock;
  /** A comment that was deleted, or marked as done. */
  readonly thread?: Thread;
  /** Several parts that became Ok together. */
  readonly parts?: { readonly ids: readonly string[]; readonly undo: () => void; readonly name?: string };
}

export function activate(context: vscode.ExtensionContext): RacoonApi {
  useParsers(context.asAbsolutePath('dist/parsers'));
  const layout = context.workspaceState.get<Layout>('layout', 'tree');
  const provider = new ChangesProvider(layout);
  const view = vscode.window.createTreeView(CHANGES_VIEW_ID, { treeDataProvider: provider.list('open'), canSelectMany: true });
  const okView = vscode.window.createTreeView(OK_VIEW_ID, { treeDataProvider: provider.list('ok'), canSelectMany: true });
  const ignoredView = vscode.window.createTreeView(IGNORED_VIEW_ID, { treeDataProvider: provider.list('ignored'), canSelectMany: true });

  const shortcuts = new Shortcuts(context);
  const decisions: Decision[] = [];

  // The list follows the block being read, in either place.
  let reading: Place | null = null;
  let revealed = '';
  let revealing = false;
  function follow(place: Place | null = reading): void {
    reading = place;
    if (!revealing) void catchUp();
  }

  /** One at a time, or an older one could finish last and win. */
  async function catchUp(): Promise<void> {
    revealing = true;
    // It fails when the list changes meanwhile, so it gets a few more tries.
    for (let failures = 0; failures < 5; ) {
      const node = reading && provider.find(reading);
      const list = node?.part === 'ok' ? okView : view;
      // Revealing in a hidden or folded list would open it.
      if (!reading || !node || !list.visible) break;
      const key = `${node.part}:${reading.blockId ?? reading.path}`;
      if (key === revealed) break;
      revealed = key;
      try {
        await list.reveal(node, { select: true, focus: false });
      } catch {
        failures += 1;
        revealed = '';
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    revealing = false;
  }

  const editors = new EditorReview(
    () => current,
    (block, file) => follow({ path: file.path, ...(block && { blockId: block.id }) }),
    shortcuts,
  );
  const comments = new EditorComments(() => current, editors);
  const edits = new CodeEdits(() => current, editors, (result) => void afterWriting(result), (uri) => comments.redraw(uri), shortcuts);
  let surface = context.workspaceState.get<Surface>('surface', 'panel');

  /** Where files opened from the panel go. */
  function besidePanel(): vscode.ViewColumn {
    const place = vscode.workspace.getConfiguration('racoon').get('openInEditor');
    return place === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
  }

  /** Names what was taken back, which may be in another file. */
  function undone(what: string): void {
    void vscode.window.setStatusBarMessage(`$(discard) ${what}`, 5000);
  }

  function undoHint(): string {
    const key = shortcuts.hint('undo');
    return key && `${key} brings it back.`;
  }

  /** Shows a block; what an editor cannot show, such as a deleted file, goes to the panel. */
  /** @param thread a comment on some lines of the block, to go to them */
  async function show(block: Block, where = surface, thread?: Thread): Promise<void> {
    current?.visit(block.id);
    const lines = thread?.lines ? current?.linesOf(thread) ?? null : null;
    if (where === 'editor' && block.kind === 'code' && fitsEditor(current?.findFile(block.path))) {
      await editors.open(block, undefined, lines && lines.count > 0 ? editors.rangeOfLines(block.path, block, lines) : null);
    } else {
      await panel.open(block.path, block.id, thread?.lines && thread.id);
    }
  }

  /** Where to start when nothing is left to review. */
  function firstShown(): Block | undefined {
    const session = current;
    return session?.snapshot.files.find((file) => session.isShown(file.path) && file.blocks.length > 0)?.blocks[0];
  }

  async function setSurface(next: Surface): Promise<void> {
    const here = editors.target(undefined);
    surface = next;
    void vscode.commands.executeCommand('setContext', 'racoon.surface', surface);
    await context.workspaceState.update('surface', surface);
    const block = here ?? current?.nextToReview() ?? firstShown();
    if (block) await show(block);
  }

  /** The user's code is in the file: say so and offer to tell the agent about it. */
  async function afterWriting({ complete, unread, block, own }: Adopted): Promise<void> {
    if (block) decisions.push({ path: block.path, id: block.id, own });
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
    if (!block || answer !== comment || !current) return;
    const target = current.findBlock(block.id);
    if (!target) return;
    await editors.open(target);
    await comments.write(target);
  }

  async function setLayout(next: Layout): Promise<void> {
    void vscode.commands.executeCommand('setContext', 'racoon.layout', next);
    provider.setLayout(next);
    revealed = '';
    follow();
    await context.workspaceState.update('layout', next);
  }

  /** The rows a list command is about: the selection, when the row is a part of it. */
  function rowsOf(part: Part, node?: Node, selected?: readonly Node[]): readonly Node[] {
    const selection = selected ?? { open: view, ok: okView, ignored: ignoredView }[part].selection;
    return (!node ? selection : selection.includes(node) ? selection : [node]).filter((row) => row.kind !== 'filter');
  }

  function blocksOf(rows: readonly Node[]): Block[] {
    const blocks = rows.flatMap((row) => provider.blocksOf(row));
    return [...new Map(blocks.map((block) => [block.id, block])).values()].filter((block) => !editors.isWriting(block));
  }

  /** The files and folders of some rows; nothing when the rules are open with unsaved changes. */
  function toIgnore(rows: readonly Node[]): Ignorable[] {
    const target = current?.rules && keyOf(vscode.Uri.file(current.rules.file));
    if (vscode.workspace.textDocuments.some(({ isDirty, uri }) => isDirty && keyOf(uri) === target)) {
      throw new Error('The ignore rules have unsaved changes. Save them first.');
    }
    return itemsOf(rows);
  }

  function itemsOf(rows: readonly Node[]): Ignorable[] {
    return rows.filter((row) => row.kind === 'file' || row.kind === 'folder')
      .map((row) => ({ path: row.path, folder: row.kind === 'folder' }));
  }

  async function ignore(rows: readonly Node[]): Promise<void> {
    const session = current;
    const items = toIgnore(rows);
    if (!session?.rules || items.length === 0) return;
    if (rows.some((row) => provider.blocksOf(row).some((block) => editors.isWriting(block)))) throw new Error(UNFINISHED);
    const { rules } = session;
    const before = await rules.read();
    await rules.ignore(items);
    const after = await rules.read();
    await session.refresh();
    const covers = (file: string) => items.some((item) => file === item.path || (item.folder && file.startsWith(`${item.path}/`)));
    const kept = session.snapshot.files.filter((file) => covers(file.path) && session.isKeptForComments(file.path)).length;
    const note = kept === 0 ? ''
      : ` ${kept === 1 ? 'A file with comments stays' : `${kept} files with comments stay`} in the list until the comments are closed.`;
    const answer = await vscode.window.showInformationMessage(`Ignoring ${nameOf(rows)}.${note}`, 'Undo');
    if (answer !== 'Undo') return;
    // Rules written in the meantime are not ours to undo.
    if ((await rules.read()) !== after) await editRules();
    else {
      await rules.write(before);
      await session.refresh();
    }
  }

  async function addRowsToCategory(rows: readonly Node[]): Promise<void> {
    const session = current;
    const items = itemsOf(rows);
    if (!session || items.length === 0) return;
    if (vscode.workspace.textDocuments.some(({ isDirty, uri }) => isDirty && isCategoryFile(uri))) {
      throw new Error('The rules of a category have unsaved changes. Save them first.');
    }
    const added = await addToCategory(session, categories, items, nameCategory);
    if (!added) return;
    await session.sortAgain();
    const { category, before, after, rules } = added;
    const edit = 'Edit Rules';
    const undo = 'Undo';
    const what = rules.length === 1 ? rules[0] : `${rules.length} rules`;
    const answer = await vscode.window.showInformationMessage(`Added to ${category.name}: ${what}`, undo, edit);
    // Rules written in the meantime are not ours to undo.
    if (answer === edit || (answer === undo && (await categories.rules(category.id)) !== after)) categoriesPage.open(category.id);
    else if (answer === undo) {
      await categories.write(category.id, before);
      await session.sortAgain();
    }
  }

  async function nameCategory(): Promise<Category | null> {
    const taken = [...await categories.list(), OTHER].map(({ name }) => name.toLowerCase());
    const name = await vscode.window.showInputBox({
      title: 'New Category',
      prompt: 'Name of the category',
      validateInput: (text) => (taken.includes(text.trim().toLowerCase()) ? 'There is a category with this name.' : text.trim() === '' ? '' : null),
    });
    return name?.trim() ? categories.create(name) : null;
  }

  function isCategoryFile(uri: vscode.Uri): boolean {
    const folder = keyOf(vscode.Uri.file(categories.folder)) + path.sep;
    const file = keyOf(uri);
    return file.startsWith(folder) && file.endsWith(CATEGORY_FILE);
  }

  async function stopIgnoring(rows: readonly Node[]): Promise<void> {
    const items = toIgnore(rows);
    if (!current?.rules || items.length === 0) return;
    const line = await current.rules.stop(items);
    await current.refresh();
    if (line === null) return;
    await editRules(line);
    void vscode.window.showInformationMessage('This rule covers more than what you chose. Change or delete it, then save.');
  }

  /** Opens the rules as text, at a line counted from 1. */
  async function editRules(line?: number): Promise<void> {
    if (!current?.rules) return;
    await current.rules.prepare();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(current.rules.file));
    const at = line === undefined ? undefined : document.lineAt(Math.min(line, document.lineCount) - 1).range;
    await vscode.window.showTextDocument(document, { preview: false, ...(at && { selection: at }) });
  }

  /** OK without going through the blocks, for changes the user trusts. */
  function approveAll(blocks: readonly Block[], where: string): void {
    if (!current) return;
    const { approved, drafted, undo } = current.approveAll(blocks);
    const kept = drafted.length === 0 ? ''
      : ` ${drafted.length === 1 ? 'A block with an unsent draft was' : `${drafted.length} blocks with unsent drafts were`} left as is.`;
    if (approved.length === 0) {
      void vscode.window.showInformationMessage(kept ? `Nothing was marked Ok.${kept}` : 'Everything here is Ok already.');
      return;
    }
    const count = amountOf(current, approved);
    const single = current.progress(blocks).total === 1;
    decisions.push({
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
    const session = current;
    if (!session) return;
    const blocks = allBlocks(session.snapshot).filter((block) => session.status(block) === 'ok' && session.isShown(block.path));
    if (blocks.length === 0) return;
    session.withdrawAll(blocks);
    // As with many Oks at once, Alt+U must not take back something older.
    decisions.length = 0;
    const { total } = session.progress(blocks);
    const count = `${amountOf(session, blocks)} ${total === 1 ? 'is' : 'are'}`;
    const kept = session.reverted().length > 0 ? ' Reverted changes stay reverted.' : '';
    void vscode.window
      .showInformationMessage(`${count} to be reviewed again.${kept}`, 'Undo')
      .then((answer) => answer === 'Undo' && session.approveAll(blocks));
  }

  function nameOf(rows: readonly Node[]): string {
    const [row] = rows;
    return rows.length !== 1 || !row ? 'the selection' : row.kind === 'folder' ? row.folder.name : path.posix.basename(row.path);
  }

  /** Asks first: the user's own code goes away. False when it can be tried again. */
  async function undoEdit(own: OwnBlock, block: Block | null): Promise<boolean> {
    const session = current;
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
    if (edits.active || isUnsaved(own.path)) {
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

  /** Opens a notebook as one, at the cell of a block. False when VS Code cannot. */
  async function openCell(block: Block): Promise<boolean> {
    const uri = editors.uriOf(block.path);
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

  function isUnsaved(file: string): boolean {
    const target = keyOf(vscode.Uri.file(path.join(current!.repository.root, file)));
    return [...vscode.workspace.textDocuments, ...vscode.workspace.notebookDocuments].some(
      (document) => document.isDirty && keyOf(document.uri) === target,
    );
  }

  /** A list of all the blocks, to jump to any of them. */
  async function goToBlock(): Promise<void> {
    const session = current;
    if (!session) return;
    const here = editors.target(undefined)?.id;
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

  /** False when the user keeps the draft, or the code is not the one that was read. */
  async function approveOne(block: Block | undefined, blockId: string): Promise<boolean> {
    if (!current) return false;
    if (block && current.status(block) === 'draft') {
      const confirm = 'Ok and Delete Draft';
      const answer = await vscode.window.showWarningMessage(
        'This block has an unsent draft.',
        { modal: true, detail: 'Ok deletes the draft, so it will not reach the agent.' },
        confirm,
      );
      if (answer !== confirm) return false;
    }
    if (!current.approve(blockId)) {
      void vscode.window.showWarningMessage('The code has changed in the meantime. Read the new version.');
      return false;
    }
    if (block) decisions.push({ path: block.path, id: block.id });
    return true;
  }

  /** Goes on to the next block, or says that nothing is left. */
  async function afterOk(blockId: string, where: Surface): Promise<void> {
    if (!current) return;
    const next = current.nextToReview(blockId);
    if (next) await show(next, where);
    else if (where === 'editor') {
      const filter = filterView(current);
      void vscode.window.setStatusBarMessage(
        filter?.hidden ? `$(filter-filled) Nothing left in ${filter.label}. The filter hides ${filter.hidden} not Ok yet.`
        : current.drafts.length > 0 ? '$(check) Nothing left to read. Your drafts are ready to send.' : finishedText(current)?.replace('✓', '$(check)') ?? '',
        6000,
      );
    }
  }

  const actions = {
    reading(blockId: string): void {
      const path = current?.findBlock(blockId)?.path ?? current?.reverted().find(({ id }) => id === blockId)?.block.path ??
        current?.looseThreads().find(({ id }) => id === blockId)?.track.path;
      if (path) follow({ path, blockId });
    },

    async nextAnswer(after: string | null, where: Surface = 'panel'): Promise<boolean> {
      const next = current?.nextAnswer(after ?? undefined);
      if (next) await show(next, where);
      return next !== undefined;
    },

    async propose(blockId: string): Promise<void> {
      const block = current?.findBlock(blockId);
      if (block && current?.status(block) !== 'ok') await edits.start(block, besidePanel());
    },

    /** Writes code where the user reads: in the panel or in the editor. */
    async editCode(blockId: string): Promise<void> {
      const block = current?.findBlock(blockId);
      if (block && surface === 'panel') await panel.writeCode(block.path, block.id);
      else await actions.propose(blockId);
    },

    /** Puts the old code of a block back into the file. */
    async revert(blockId: string, where: Surface = 'panel'): Promise<void> {
      const session = current;
      const block = session?.findBlock(blockId);
      if (!session || !block) return;
      const file = session.findFile(block.path);
      const piece = file && isOnePiece(file) ? pieceWords(file) : null;
      const { action, done } = piece ?? revertWords(session.isOwn(block));
      if (edits.active || isUnsaved(block.path)) {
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
      if (record) decisions.push({ path: block.path, id: record.id });
      if (record && (wholeFile || record.kind === 'deleted')) {
        // The file itself came or went, which may not be expected.
        void vscode.window
          .showInformationMessage(`${path.posix.basename(block.path)} is ${wholeFile ? 'back in the project' : 'deleted'}.`, 'Undo')
          .then((answer) => (answer === 'Undo' ? actions.undoRevert(record.id) : undefined));
      } else void vscode.window.setStatusBarMessage(`$(discard) ${piece ? path.posix.basename(block.path) : titleOf(block)}: ${done.toLowerCase()}. ${undoHint() || 'Undo it from the Ok section.'}`, 5000);
      const next = session.nextToReview(Math.max(position, 0));
      if (next) await show(next, where);
    },

    /** False when it can be tried again. */
    async undoRevert(id: string): Promise<boolean> {
      const session = current;
      const item = session?.reverted().find((other) => other.id === id);
      if (!session || !item) return true;
      if (edits.active || isUnsaved(item.block.path)) {
        void vscode.window.showWarningMessage('The file has unsaved changes or a version you are still writing. Finish it, then undo again.');
        return false;
      }
      if ((await session.undoRevert(id)) === 'changed') {
        void vscode.window.showWarningMessage(`${titleOf(item.block)}: the code around has changed since. Nothing was overwritten.`);
        return true;
      }
      void vscode.window.setStatusBarMessage(`$(redo) ${titleOf(item.block)}: the change is back, to be reviewed.`, 5000);
      return true;
    },

    /** Takes back the OK, or what led to it. */
    async undo(blockId: string): Promise<void> {
      if (current?.reverted().some(({ id }) => id === blockId)) {
        await actions.undoRevert(blockId);
        return;
      }
      const block = current?.findBlock(blockId);
      if (!current || !block) return;
      const own = current.ownOf(block);
      if (own?.edit) await undoEdit(own, block);
      else if (current.pieceStatus(block) === 'ok') current.withdrawAll(current.pieceOf(block));
      else current.withdrawApproval(block.id);
    },

    /** Takes back the latest decision that still stands, and goes back to its block. */
    async undoLast(where: Surface = 'panel'): Promise<void> {
      const session = current;
      if (!session) return;
      for (let last = decisions.pop(); last; last = decisions.pop()) {
        const { path: file, id, own, thread, parts } = last;
        if (thread) {
          if (!session.restoreDraft(thread)) continue;
          const about = session.blockOf(thread);
          undone(`${thread.track.label ?? path.posix.basename(file)}: ${thread.state === 'draft' ? 'your draft is back' : 'your request is open again'}.`);
          if (about) await show(about, where, thread);
          else await panel.open(thread.track.path, thread.id);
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
          if (!await actions.undoRevert(id)) {
            decisions.push(last);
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
          if (!await undoEdit(own, block)) decisions.push(last);
          return;
        }
        // Only the Ok: what the user wrote in the block is another decision.
        session.withdrawApproval(block.id);
        undone(`${titleOf(block)}: no longer Ok.`);
        return;
      }
      void vscode.window.setStatusBarMessage('There is nothing to undo.', 3000);
    },

    /** Deletes a draft, or closes a request. In Review and Send there is no key to undo it with. */
    discard(threadId: string, offerUndo = false): void {
      const session = current;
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
      decisions.push({ path: thread.track.path, id: thread.id, thread });
      void vscode.window.setStatusBarMessage(`$(${thread.state === 'draft' ? 'trash' : 'check'}) ${what} ${undoHint()}`, 5000);
    },

    /** Goes to where the code of a comment is now, in the review or only in the file. */
    async goToCode(threadId: string): Promise<void> {
      const session = current;
      const thread = session?.findThread(threadId);
      if (!session || !thread) return;
      const block = session.blockOf(thread);
      if (block) {
        await show(block, surface, thread);
        return;
      }
      const where = session.whereabouts(thread);
      if (!where?.present) {
        await panel.open(thread.track.path, thread.id);
        return;
      }
      const uri = editors.uriOf(thread.track.path);
      const at = where.line === null ? undefined : new vscode.Range(where.line - 1, 0, where.line - 1, 0);
      await editors.show(uri, () => vscode.commands.executeCommand('vscode.open', uri, {
        viewColumn: besidePanel(), preview: true, ...(at && { selection: at }),
      }));
    },

    async discardAll(): Promise<void> {
      const session = current;
      const count = session?.drafts.length ?? 0;
      if (!session || count === 0) return;
      const drafts = (number: number) => (number === 1 ? '1 draft' : `${number} drafts`);
      const held = session.drafts.filter((thread) => thread.held).length;
      const confirm = 'Delete All';
      const answer = await vscode.window.showWarningMessage(
        `Delete ${drafts(count)}?`,
        {
          modal: true,
          detail: `All comments and proposed code that were not sent yet go away${held > 0 ? `, including ${held} saved for later` : ''}. Your files, the general instructions and what was already sent stay as they are.`,
        },
        confirm,
      );
      if (answer !== confirm) return;
      const deleted = session.discardAll();
      if ((await vscode.window.showInformationMessage(`${drafts(deleted.length)} deleted.`, 'Undo')) !== 'Undo') return;
      const missing = deleted.filter((thread) => !session.restoreDraft(thread)).length;
      if (missing > 0) {
        void vscode.window.showWarningMessage(`${drafts(missing)} could not come back: there is a newer one in the same place.`);
      }
    },

    async approve(blockId: string, where: Surface = 'panel'): Promise<void> {
      if (!current) return;
      const block = current.findBlock(blockId);
      const piece = block ? current.pieceOf(block) : [];
      const parts = block ? current.toApprove(block) : [];
      // Parts with a comment wait for the agent; Ok is about the rest, if there is any.
      if (block && piece.length > 1 && parts.length > 0) {
        const { approved, undo } = current.approveAll(parts);
        decisions.push({ path: block.path, id: block.id, parts: { ids: approved.map(({ id }) => id), undo } });
        const waiting = piece.filter((part) => current!.status(part) !== 'ok').length;
        if (waiting > 0) {
          void vscode.window.setStatusBarMessage(`$(check) The rest is Ok. ${waiting === 1 ? 'The block with your comment stays' : `The ${waiting} blocks with your comments stay`} open.`, 5000);
        }
      } else if (block && piece.length > 1) {
        // Only drafts are left, and Ok would delete them.
        void vscode.window.showInformationMessage('The blocks still open have your unsent comments. Send them, or delete them first.');
        return;
      } else {
        if (!await approveOne(block, blockId)) return;
      }
      await afterOk(blockId, where);
    },

    async openFile(blockId: string): Promise<void> {
      const gone = current?.reverted().find(({ id }) => id === blockId);
      if (current && gone && gone.kind !== 'deleted') {
        const uri = editors.uriOf(gone.block.path);
        await editors.show(uri, () => vscode.window.showTextDocument(uri, {
          viewColumn: besidePanel(), preview: true, selection: new vscode.Range(gone.line, 0, gone.line, 0),
        }));
        return;
      }
      const block = current?.findBlock(blockId);
      if (!current || !block) return;
      if (isNotebook(block.path) && await openCell(block)) return;
      if (block.kind === 'code' && fitsEditor(current.findFile(block.path))) {
        await editors.open(block, besidePanel());
        return;
      }
      const uri = vscode.Uri.file(path.join(current.repository.root, block.path));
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
    },

    async apply(threadId: string): Promise<void> {
      const thread = current?.drafts.find((draft) => draft.id === threadId);
      const block = thread && current?.blockOf(thread);
      if (!current || !thread) return;
      if (block) {
        if (isUnsaved(block.path)) {
          void vscode.window.showWarningMessage(
            'The file has unsaved changes in the editor. Save it, then apply again.',
          );
          return;
        }
      }
      const result = await current.apply(threadId, (adopted) => void afterWriting(adopted));
      if (result === 'applied' || result === 'review') return;
      const warnings = {
        changed: 'The code has changed since you wrote your version. Nothing was overwritten and your version is kept.',
        unsupported: 'Racoon can only write to regular UTF-8 text files. Your version is kept.',
        missing: 'There is no proposed code for this block anymore.',
      };
      void vscode.window.showWarningMessage(warnings[result]);
    },

    async send(): Promise<void> {
      if (!current) return;
      const deliver = (message: string) => vscode.env.clipboard.writeText(message);
      let result = await current.send(deliver);
      if (result.kind === 'ignored') {
        const count = result.threads.length;
        const resend = { title: 'Ask Again' };
        const drop = { title: 'Drop' };
        const answer = await vscode.window.showWarningMessage(
          count === 1
            ? 'You asked for a change before, but the code is still the same. Ask again?'
            : `You asked for ${count} changes before, but the code is still the same. Ask again?`,
          {
            modal: true,
            detail: result.threads
              .map((thread) => `• ${thread.track.label ?? thread.track.path}: ${thread.comment.trim() || 'proposed code'}`)
              .join('\n'),
          },
          resend,
          drop,
        );
        if (!answer) return;
        result = await current.send(deliver, answer === resend ? 'resend' : 'drop');
      }
      if (result.kind === 'nothing') {
        void vscode.window.showInformationMessage('Nothing to send. Write a comment or propose code first.');
      } else if (result.kind === 'sent') {
        // The page itself says what happened.
        if (recap.active) return;
        const { count } = result;
        const show = 'Show Message';
        void vscode.window
          .showInformationMessage(
            `${count === 0 ? 'Your note is' : count === 1 ? '1 comment' : `${count} comments`} copied. Paste the message into the agent’s chat.`,
            show,
          )
          .then((answer) => (answer === show ? recap.open() : undefined));
      }
    },

    async recap(): Promise<void> {
      recap.open();
      // What the agent changed a moment ago has to be in the message.
      await current?.refresh();
    },

    async copy(): Promise<void> {
      if (!current) return;
      await current.refresh();
      if (current.error) throw new Error(current.error);
      await vscode.env.clipboard.writeText(current.preview());
      void vscode.window.setStatusBarMessage('$(check) Message copied. Your drafts are still here.', 4000);
    },

    async copyLast(): Promise<void> {
      if (!current?.lastSent) return;
      await vscode.env.clipboard.writeText(current.lastSent.text);
      void vscode.window.setStatusBarMessage('$(check) The last message was copied again.', 4000);
    },

    async openText(): Promise<void> {
      if (!current) return;
      const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: current.preview() });
      await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
    },

    async openThread(thread: Thread): Promise<void> {
      if (thread.track.kind === 'file') await panel.open(thread.track.path);
      else await actions.goToCode(thread.id);
    },

    async review(): Promise<void> {
      await current?.refresh();
      // From here the whole review is meant, not only the kinds of files looked at last.
      if (current && !current.nextToReview() && filterView(current)?.hidden) current.setFilter([]);
      const next = current?.nextToReview() ?? firstShown();
      if (next) await show(next);
      else void vscode.window.showInformationMessage('There is nothing to review.');
    },

    async pickScope(): Promise<void> {
      const session = current;
      if (session) await pickScope(session, (scope) => search(() => session.setScope(scope), true));
    },

    pickFilter(): void {
      if (current) pickFilter(current, (id) => categoriesPage.open(id));
    },
  };

  const panel = new ReviewPanel(context.extensionUri, () => current, actions, shortcuts);
  // The same in all projects, so not in the storage of this one.
  const categories = new Categories(path.join(context.globalStorageUri.fsPath, 'categories'));
  const categoriesPage = new CategoriesPage(context.extensionUri, categories, () => current, (file) => panel.open(file));
  const recap = new RecapPage(context.extensionUri, () => current, actions, shortcuts);

  const raccoon = new RaccoonView(context.extensionUri, {
    session: () => current,
    seesList: () => view.visible,
    emptyList: (on) => provider.hold(on),
    refresh: () => search(async () => current?.refresh()),
    pickScope: () => actions.pickScope(),
  });

  /** For what the user asked for: the raccoon shows the work in the place of the list, or the list has its bar. */
  function search(work: () => Promise<void>, other = false): Promise<void> {
    return raccoon.search(async () => {
      await vscode.window.withProgress({ location: { viewId: raccoon.here ? RACCOON_VIEW_ID : CHANGES_VIEW_ID } }, work);
    }, other);
  }

  function render(): void {
    provider.show(current);
    const { done, total } = current?.progress() ?? { done: 0, total: 0 };
    const drafts = current?.drafts.length ?? 0;
    view.description = current ? `${current.scopeLabel}${total > 0 ? ` · ${done} of ${total} Ok` : ''}` : '';
    const session = current;
    const filtered = (session?.filter.size ?? 0) > 0;
    const okShown = !session || !filtered ? done
      : session.progress(allBlocks(session.snapshot).filter((block) => session.isShown(block.path))).done +
        session.reverted().filter(({ block }) => session.isShown(block.path)).length;
    okView.description = done === 0 ? '' : filtered ? `${okShown} of ${done} shown` : String(done);
    const ignored = current?.ignored.length ?? 0;
    ignoredView.description = ignored === 1 ? '1 file' : `${ignored} files`;
    view.badge =
      total > done ? { value: total - done, tooltip: `Not Ok yet: ${amountOf(current!, current!.filterOk(allBlocks(current!.snapshot), false))}` } : undefined;
    const lines = [
      current?.error,
      current && finishedText(current),
      current && requestsText(current),
    ].filter(Boolean);
    view.message = lines.join('\n');
    for (const [key, value] of Object.entries({
      state: current ? 'ready' : !vscode.workspace.isTrusted ? 'untrusted' : allowCommand ? 'unsafe' : 'none',
      hasDrafts: drafts > 0,
      hasOk: okShown > 0,
      filtered,
      empty: current !== null && current.loaded && total === 0,
      since: current?.scope.kind === 'since',
      hasIgnored: ignored > 0,
    })) {
      void vscode.commands.executeCommand('setContext', `racoon.${key}`, value);
    }
    editors.update();
    comments.update();
    void panel.update();
    recap.update();
    raccoon.update(provider.isEmpty && !current?.error && !(current && requestsText(current)), view.description);
    void categoriesPage.update();
    // A block that has just become OK is now in the other list.
    follow();
    void greet(total - done, done > 0 || drafts > 0 || (session?.requests.total ?? 0) > 0);
  }

  /** Once, on the first changes after installing: until then nothing tells the user where to start. */
  async function greet(left: number, used: boolean): Promise<void> {
    if ((left === 0 && !used) || context.globalState.get('greeted')) return;
    await context.globalState.update('greeted', true);
    if (used) return;
    const answer = await vscode.window.showInformationMessage(
      left === 1 ? 'Racoon found 1 change to review.' : `Racoon found ${left} changes to review.`, 'Start',
    );
    if (!answer) return;
    await vscode.commands.executeCommand(`${CHANGES_VIEW_ID}.focus`);
    await actions.review();
  }

  async function step(by: 1 | -1, from: unknown): Promise<void> {
    const here = editors.target(undefined)?.id;
    if (by === -1 || !await actions.nextAnswer(typeof from === 'string' ? from : here ?? null, 'editor')) await editors.step(by, from);
    // A click on an arrow may take the keyboard away from the code.
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }

  /** Runs an editor command on the block it was given or on the one at the cursor. */
  function onBlock(run: (block: Block, session: ReviewSession) => unknown) {
    return async (argument?: unknown) => {
      const block = editors.target(argument);
      if (block && current) await run(block, current);
      else void vscode.window.setStatusBarMessage('Put the cursor in a block first.', 4000);
    };
  }

  /** Like `onBlock`, for what makes no sense on a version still being written. */
  function onFinished(run: (block: Block, session: ReviewSession) => unknown) {
    return onBlock((block, session) => {
      if (!editors.isWriting(block)) return run(block, session);
      void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
      return undefined;
    });
  }

  /** Like `onFinished`, for what questions the code: not on a block that is OK. */
  function onOpen(run: (block: Block, session: ReviewSession) => unknown) {
    return onBlock((block, session) => {
      if (session.status(block) !== 'ok' || editors.isWriting(block)) return run(block, session);
      void vscode.window.setStatusBarMessage('This code is Ok. Undo the Ok first.', 4000);
      return undefined;
    });
  }

  const commentOnBlock = onOpen(async (block) => {
    if (editors.isWriting(block)) {
      void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
      return;
    }
    await editors.open(block);
    await comments.write(block);
  });

  async function commentOnLines({ document, selection: { start, end } }: vscode.TextEditor): Promise<void> {
    // A selection of whole lines ends at the start of the next one.
    const last = end.line > start.line && end.character === 0 ? end.line - 1 : end.line;
    const block = editors.linesAt(document, start.line, last)?.block;
    if (block && editors.isWriting(block)) void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
    else if (block && current?.status(block) === 'ok') void vscode.window.setStatusBarMessage('This code is Ok. Undo the Ok first.', 4000);
    else await comments.writeOnLines(document, start.line, last);
  }

  type CommentItem = vscode.CommentThread | ShownComment;
  function onThread(run: (threadId: string) => unknown) {
    return async (item: CommentItem) => {
      const id = comments.threadIdOf(item);
      if (id) await run(id);
    };
  }

  /** For the comments that have a row of their own in the list. */
  function onRows(run: (threadId: string) => unknown) {
    return async (node?: Node, selected?: Node[]) => {
      for (const row of rowsOf('open', node, selected)) if (row.kind === 'comment') await run(row.thread.id);
    };
  }

  /** A command with a shortcut that also works in the panel, where the page knows what it is about. */
  function shared(action: KeyAction, run: (...args: never[]) => unknown): vscode.Disposable {
    return command(SHORTCUTS[action], (...args: never[]) =>
      args.length === 0 && panel.focused ? panel.press(action) : run(...args));
  }

  let moving: NodeJS.Timeout | undefined;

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

  let starting: Promise<void> | null = null;

  /** Two at once would leave two reviews writing the same file. */
  function start(): Promise<void> {
    starting ??= search(openReview).finally(() => (starting = null));
    return starting;
  }

  let failure: string | null = null;
  /** What the user can run when Git refuses the folder. Racoon leaves the settings of Git alone. */
  let allowCommand: string | null = null;

  /** Racoon starts with every window, so a failure waits until the user looks at the list. */
  function tellFailure(): void {
    if (failure === null || !view.visible) return;
    void vscode.window.showErrorMessage(`Racoon could not start: ${failure}`);
    failure = null;
  }

  async function openReview(): Promise<void> {
    // Git runs what the settings of a repository say, so not before the user trusts it.
    if (!vscode.workspace.isTrusted) return render();
    failure = null;
    allowCommand = null;
    void vscode.commands.executeCommand('setContext', 'racoon.state', 'loading');
    try {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        if (folder.uri.scheme !== 'file' || !context.storageUri) continue;
        if (!await hasGitFolder(folder.uri.fsPath)) continue;
        const repository = await findRepository(folder.uri.fsPath);
        if (!repository) continue;
        const name = createHash('sha256').update(repository.realRoot).digest('hex').slice(0, 16);
        const store = new Store(path.join(context.storageUri.fsPath, `review-${name}.json`));
        const { state, damagedCopy } = await store.load();
        if (damagedCopy) {
          void vscode.window.showWarningMessage(
            `The review data was damaged and starts from scratch. The old copy is at ${damagedCopy}`,
          );
        }
        // Named for the tab it is edited in.
        const rules = new IgnoreRules(path.join(context.storageUri.fsPath, name, 'racoon-ignore'));
        const session = new ReviewSession(repository, state, store, rules, categories);
        current = session;
        session.onStep = (step) => raccoon.step(step);
        context.subscriptions.push(
          { dispose: session.onChange(render) },
          vscode.workspace.onDidSaveTextDocument(({ uri }) => {
            if (keyOf(uri) === keyOf(vscode.Uri.file(rules.file))) void session.refresh();
            else if (isCategoryFile(uri)) void session.sortAgain();
          }),
          ...watch(session),
        );
        await session.refresh();
        return;
      }
      render();
    } catch (error) {
      allowCommand = safeDirectoryCommand(error);
      render();
      // The list explains this one.
      if (allowCommand) return;
      failure = error instanceof Error ? error.message : String(error);
      tellFailure();
    }
  }

  context.subscriptions.push(
    shortcuts,
    vscode.window.registerWebviewViewProvider(RACCOON_VIEW_ID, raccoon),
    shortcuts.onChange(() => {
      panel.showHints();
      recap.showHints();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (['racoon.contextLines', 'racoon.navigateOkBlocks'].some((name) => event.affectsConfiguration(name))) void panel.update();
      if (event.affectsConfiguration('racoon.showRaccoon')) render();
      if (['racoon.codeView', 'racoon.previewMarkdown'].some((name) => event.affectsConfiguration(name))) void panel.followView();
    }),
    view,
    ignoredView,
    okView,
    okView.onDidChangeVisibility(({ visible }) => {
      revealed = '';
      if (visible) follow();
    }),
    vscode.window.registerFileDecorationProvider(rowColors),
    view.onDidChangeVisibility(({ visible }) => {
      revealed = '';
      if (visible) {
        follow();
        raccoon.look();
      }
      tellFailure();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void start()),
    panel,
    recap,
    categoriesPage,
    editors,
    comments,
    edits,
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (!editors.fileOf(document.uri)) return;
      // Comments follow their blocks, once the typing pauses.
      clearTimeout(moving);
      moving = setTimeout(() => comments.update(), 150);
    }),
    { dispose: () => clearTimeout(moving) },
    // The code in comments is colored for the theme.
    vscode.window.onDidChangeActiveColorTheme(() => comments.update()),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (editors.fileOf(document.uri)) comments.update();
    }),
    command('racoon.open', async (file: string, blockId?: string) => {
      const block = blockId === undefined ? undefined : current?.findBlock(blockId);
      const thread = blockId === undefined ? undefined : current?.findThread(blockId);
      if (block) await show(block);
      else if (thread && current?.blockOf(thread)) await actions.goToCode(thread.id);
      else await panel.open(file, blockId);
    }),
    command('racoon.useEditor', () => setSurface('editor')),
    command('racoon.usePanel', () => setSurface('panel')),
    shared('nextFile', () => editors.stepFile(1)),
    shared('previousFile', () => editors.stepFile(-1)),
    shared('next', (from?: unknown) => step(1, from)),
    shared('previous', (from?: unknown) => step(-1, from)),
    command(SHORTCUTS.marks, async () => {
      const shown = await editors.toggleMarks();
      const key = shortcuts.hint('marks');
      void vscode.window.setStatusBarMessage(shown
        ? '$(eye) Blocks are shown in every changed file.'
        : `$(eye-closed) Blocks are shown only in files you open from Racoon.${key && ` ${key} shows them everywhere.`}`, 5000);
    }),
    command('racoon.goToBlock', goToBlock),
    shared('ok', onFinished((block) => actions.approve(block.id, 'editor'))),
    shared('revert', onOpen((block) => actions.revert(block.id, 'editor'))),
    command('racoon.undoRevert', (item: Node | string) =>
      actions.undoRevert(typeof item === 'string' ? item : item.kind === 'reverted' ? item.item.id : '')),
    ...(['change', 'own'] as const).map((change) =>
      command(`racoon.revert.${change}`, async (node?: Node) => {
        // From the list, or from the menu of the editor.
        if (node?.kind === 'block') await actions.revert(node.block.id, surface);
        else await vscode.commands.executeCommand('racoon.block.revert');
      })),
    shared('undo', async (argument?: unknown) => {
      if (typeof argument !== 'string') {
        const here = editors.target(undefined);
        if (!here || !editors.isWriting(here)) return actions.undoLast('editor');
      }
      await onFinished((block) => actions.undo(block.id))(argument);
    }),
    shared('deleteDraft', onFinished((block, session) => {
      const draft = session.draftOf(block) ?? session.threadsOf(block).find((thread) => thread.state === 'draft');
      if (draft) actions.discard(draft.id);
    })),
    shared('comment', async (argument?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const here = typeof argument === 'string' || !editor || !editors.isMarked(editor.document.uri) || !editors.fileOf(editor.document.uri) ? null : editor;
      // What is selected is what the comment is about; between blocks, the line of the cursor.
      if (here && (!here.selection.isEmpty || !editors.target(undefined))) await commentOnLines(here);
      else await commentOnBlock(argument);
    }),
    shared('propose', onOpen((block) => edits.start(block))),
    shared('done', () => edits.propose()),
    shared('write', () => edits.write()),
    shared('cancel', () => edits.cancel()),
    command('racoon.write.elsewhere', () => edits.showElsewhere()),
    command('racoon.block.open', () => panel.press('open')),
    command(SHORTCUTS.view, () => panel.press('view')),
    command(SHORTCUTS.preview, () => panel.press('preview')),
    command('racoon.block.compare', onBlock(async (block, session) => {
      if (session.findFile(block.path)?.status === 'added') {
        void vscode.window.setStatusBarMessage('This file is new; there is no old version.', 4000);
      } else await editors.compare(block);
    })),
    shared('commentFile', async (argument?: Node | vscode.Uri) => {
      const editor = vscode.window.activeTextEditor;
      const name =
        argument && 'kind' in argument ? argument.path : editor && editors.fileOf(editor.document.uri)?.path;
      const file = name === undefined ? undefined : current?.findFile(name);
      if (!file) {
        void vscode.window.showInformationMessage('Open a file from the list first.');
        return;
      }
      if (current?.isFileOk(file.path) && !current.fileThreads(file.path).some((thread) => thread.state === 'draft')) {
        void vscode.window.setStatusBarMessage('This file is Ok. Undo the Ok first.', 4000);
        return;
      }
      const inEditor = editor && editors.fileOf(editor.document.uri) === file;
      if (!fitsEditor(file) || wholeBlock(file) || (surface === 'panel' && !inEditor)) {
        await panel.commentOnFile(file.path);
        return;
      }
      if (inEditor) editors.mark(editor.document.uri);
      else {
        const uri = editors.uriOf(file.path);
        await editors.show(uri, () => vscode.window.showTextDocument(uri));
      }
      await comments.writeOnFile(file.path);
    }),
    command('racoon.comment.create', (reply: vscode.CommentReply) => comments.create(reply)),
    command('racoon.comment.save', (comment: ShownComment) => comments.save(comment)),
    command('racoon.comment.cancel', (comment: ShownComment) => comments.cancel(comment)),
    command('racoon.comment.edit', onThread((id) => {
      const draft = current?.drafts.find((thread) => thread.id === id);
      if (draft) comments.edit(draft);
    })),
    command('racoon.comment.delete', onThread(actions.discard)),
    command('racoon.list.discard', onRows((id) => actions.discard(id))),
    command('racoon.list.done', onRows((id) => actions.discard(id))),
    command('racoon.list.resend', onRows((id) => current?.resend(id))),
    command('racoon.list.goToCode', onRows(actions.goToCode)),
    command('racoon.comment.dismiss', onThread(actions.discard)),
    command('racoon.comment.resend', onThread((id) => current?.resend(id))),
    command('racoon.comment.editCode', onThread(async (id) => {
      const draft = current?.drafts.find((thread) => thread.id === id);
      const block = draft && current?.blockOf(draft);
      if (block) await edits.start(block);
    })),
    command('racoon.comment.apply', onThread((id) => actions.apply(id))),
    command('racoon.withdraw', async (node: Node) => {
      if (node.kind === 'block') await actions.undo(node.block.id);
    }),
    command('racoon.list.ok', (node?: Node, selected?: Node[]) => {
      const rows = rowsOf('open', node, selected);
      if (rows.length > 0) approveAll(blocksOf(rows), nameOf(rows));
    }),
    command('racoon.list.undo', async (node?: Node, selected?: Node[]) => {
      const rows = rowsOf('ok', node, selected);
      current?.withdrawAll(blocksOf(rows));
      for (const row of rows) if (row.kind === 'reverted') await actions.undoRevert(row.item.id);
    }),
    command('racoon.list.undoAll', undoAllOk),
    command('racoon.list.openFile', async (node: Node) => {
      if (current?.findFile(node.path)?.status === 'deleted') {
        await panel.open(node.path);
        return;
      }
      const uri = editors.uriOf(node.path);
      await editors.show(uri, () => vscode.commands.executeCommand('vscode.open', uri));
    }),
    command('racoon.ignore', (node?: Node, selected?: Node[]) => ignore(rowsOf('open', node, selected))),
    command('racoon.stopIgnoring', (node?: Node, selected?: Node[]) => stopIgnoring(rowsOf('ignored', node, selected))),
    command('racoon.editIgnoreRules', () => editRules()),
    command('racoon.filter', actions.pickFilter),
    command('racoon.filter.change', actions.pickFilter),
    command('racoon.clearFilter', () => current?.setFilter([])),
    command('racoon.editCategories', () => categoriesPage.open()),
    command('racoon.addToCategory', (node?: Node, selected?: Node[]) =>
      addRowsToCategory(rowsOf(node?.part ?? 'open', node, selected))),
    command('racoon.openIgnored', async (node: Node) => {
      const file = current?.ignored.find((each) => each.path === node.path);
      if (file) await editors.showChanges(file);
    }),
    command('racoon.showRaccoon', () => setRaccoon(true)),
    command('racoon.hideRaccoon', () => setRaccoon(false)),
    command('racoon.viewAsTree', () => setLayout('tree')),
    command('racoon.viewAsList', () => setLayout('list')),
    command('racoon.send', () => (recap.focused ? recap.press('send') : actions.send())),
    command('racoon.settings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`)),
    command('racoon.shortcuts', () => vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', `@ext:${context.extension.id}`)),
    shared('recap', actions.recap),
    command('racoon.pickScope', actions.pickScope),
    command('racoon.copyAllowCommand', async () => {
      if (!allowCommand) return;
      await vscode.env.clipboard.writeText(allowCommand);
      void vscode.window.setStatusBarMessage('$(check) Copied. Run it in a terminal, then choose Look Again.', 6000);
    }),
    command('racoon.refresh', () => (current ? search(() => current!.refresh()) : start())),
  );

  void vscode.commands.executeCommand('setContext', 'racoon.surface', surface);
  void vscode.commands.executeCommand('setContext', 'racoon.layout', layout);
  return { changesView: view, okView, ignoredView, panel, recap, raccoon, categories: categoriesPage, editors, edits, started: start(), session: () => current };
}

export async function deactivate(): Promise<void> {
  await current?.flush();
  current = null;
}
