import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import { findRepository } from '../git/history.ts';
import type { Block, Thread } from '../core/types.ts';
import { type Adopted, ReviewSession } from '../session/session.ts';
import { type OwnBlock, Store } from '../session/store.ts';
import { listedPaths, titleOf } from '../session/viewModel.ts';
import { CHANGES_VIEW_ID, ChangesProvider, type Layout, type Node, OK_VIEW_ID, rowColors } from './changesView.ts';
import { EditorComments, type ShownComment } from './editorComments.ts';
import { EditorReview, fitsEditor, STATUS } from './editorReview.ts';
import { ReviewPanel } from './panel.ts';
import { RecapPage } from './recapPage.ts';
import { CodeEdits } from './codeEdits.ts';
import { pickScope } from './scopePicker.ts';

export interface RacoonApi {
  readonly changesView: vscode.TreeView<Node>;
  readonly okView: vscode.TreeView<Node>;
  readonly panel: ReviewPanel;
  readonly recap: RecapPage;
  readonly editors: EditorReview;
  readonly edits: CodeEdits;
  /** Resolves when the project has been read for the first time. */
  readonly started: Promise<void>;
  session(): ReviewSession | null;
}

/** Where blocks are read: in Racoon's own page or in normal editors. */
type Surface = 'panel' | 'editor';

const REFRESH_DELAY = 300;
const UNFINISHED = 'Finish your version first: propose it, write it to the file or cancel it.';

let current: ReviewSession | null = null;

export function activate(context: vscode.ExtensionContext): RacoonApi {
  const layout = context.workspaceState.get<Layout>('layout', 'tree');
  const provider = new ChangesProvider('open', layout);
  const okProvider = new ChangesProvider('ok', layout);
  const view = vscode.window.createTreeView(CHANGES_VIEW_ID, { treeDataProvider: provider, canSelectMany: true });
  const okView = vscode.window.createTreeView(OK_VIEW_ID, { treeDataProvider: okProvider, canSelectMany: true });

  // The list follows the block being read, in either place.
  let reading: Node | null = null;
  let revealed = '';
  let revealing = false;
  function follow(node: Node | null = reading): void {
    reading = node;
    if (!revealing) void catchUp();
  }

  /** One at a time, or an older one could finish last and win. */
  async function catchUp(): Promise<void> {
    revealing = true;
    // It fails when the list changes meanwhile, so it gets a few more tries.
    for (let failures = 0; failures < 5; ) {
      const list = !reading ? null : provider.has(reading) ? view : okProvider.has(reading) ? okView : null;
      // Revealing in a hidden list would open it.
      if (!reading || !list?.visible) break;
      const key = `${list === okView}:${reading.kind === 'block' ? reading.block.id : reading.path}`;
      if (key === revealed) break;
      revealed = key;
      try {
        await list.reveal(reading, { select: true, focus: false });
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
    (block, file) => follow(block ? { kind: 'block', path: file.path, block } : { kind: 'file', path: file.path }),
  );
  const comments = new EditorComments(() => current, editors);
  const edits = new CodeEdits(() => current, editors, (result) => void afterWriting(result), (uri) => comments.redraw(uri));
  let surface = context.workspaceState.get<Surface>('surface', 'panel');

  /** Shows a block; what an editor cannot show, such as a deleted file, goes to the panel. */
  async function show(block: Block, where = surface): Promise<void> {
    if (where === 'editor' && block.kind === 'code' && fitsEditor(current?.findFile(block.path))) {
      await editors.open(block);
    } else {
      await panel.open(block.path, block.id);
    }
  }

  async function setSurface(next: Surface): Promise<void> {
    const here = editors.target(undefined);
    surface = next;
    void vscode.commands.executeCommand('setContext', 'racoon.surface', surface);
    await context.workspaceState.update('surface', surface);
    const block = here ?? current?.nextToReview() ?? current?.snapshot.files[0]?.blocks[0];
    if (block) await show(block);
  }

  /** The user's code is in the file: say so and offer to tell the agent about it. */
  async function afterWriting({ complete, block, own }: Adopted): Promise<void> {
    const undo = 'Undo';
    const comment = 'Comment for the Agent';
    const answer = !complete
      ? await vscode.window.showWarningMessage(
          'Your code is in the file, but the block also holds other changes and still has to be read.', undo,
        )
      : block
        ? await vscode.window.showInformationMessage('Your code is in the file and marked OK.', comment, undo)
        : await vscode.window.showInformationMessage(
            'Your code is in the file. It is the same as before the agent’s change, so the block left the list.', undo,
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
    okProvider.setLayout(next);
    revealed = '';
    follow();
    await context.workspaceState.update('layout', next);
  }

  /** The rows a list command is about: the selection, when the row is a part of it. */
  function rowsOf(list: vscode.TreeView<Node>, node?: Node, selected?: readonly Node[]): readonly Node[] {
    const selection = selected ?? list.selection;
    return !node ? selection : selection.includes(node) ? selection : [node];
  }

  function blocksOf(rows: readonly Node[], from: ChangesProvider): Block[] {
    const blocks = rows.flatMap((row) => from.blocksOf(row));
    return [...new Map(blocks.map((block) => [block.id, block])).values()].filter((block) => !editors.isWriting(block));
  }

  /** OK without going through the blocks, for changes the user trusts. */
  function approveAll(blocks: readonly Block[], where: string): void {
    if (!current) return;
    const { approved, drafted, undo } = current.approveAll(blocks);
    const kept = drafted.length === 0 ? ''
      : ` ${drafted.length === 1 ? 'A block with an unsent draft was' : `${drafted.length} blocks with unsent drafts were`} left as is.`;
    if (approved.length === 0) {
      void vscode.window.showInformationMessage(kept ? `Nothing was marked OK.${kept}` : 'Everything here is OK already.');
      return;
    }
    if (blocks.length === 1) return;
    const count = `${approved.length} ${approved.length === 1 ? 'block' : 'blocks'}`;
    void vscode.window
      .showInformationMessage(`${count} marked OK in ${where}.${kept}`, 'Undo')
      .then((answer) => answer === 'Undo' && undo());
  }

  function nameOf(rows: readonly Node[]): string {
    const [row] = rows;
    return rows.length !== 1 || !row ? 'the selection' : row.kind === 'folder' ? row.folder.name : path.posix.basename(row.path);
  }

  /** Asks first: the user's own code goes away. */
  async function undoEdit(own: OwnBlock, block: Block | null): Promise<void> {
    const session = current;
    if (!session) return;
    const restore = 'Restore Previous Code';
    const only = 'Keep My Code, Undo OK';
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
    if (answer !== restore) return;
    if (edits.active || isUnsaved(own.path)) {
      void vscode.window.showWarningMessage('The file has unsaved changes or a version you are still writing. Finish it, then undo again.');
      return;
    }
    const result = await session.undoEdit(own);
    if (result === 'changed') {
      void vscode.window.showWarningMessage('The code has changed since your edit. Nothing was overwritten.');
    } else if (result === 'partly') {
      void vscode.window.showWarningMessage(
        'The block is back, but the file has changed since, so the changes you made elsewhere in it are still there.',
      );
    } else void vscode.window.setStatusBarMessage('$(discard) The code from before your edit is back.', 4000);
  }

  function isUnsaved(file: string): boolean {
    const target = vscode.Uri.file(path.join(current!.repository.root, file)).fsPath.toLowerCase();
    return vscode.workspace.textDocuments.some(
      (document) => document.isDirty && document.uri.fsPath.toLowerCase() === target,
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
          return { label: `$(${icon}) ${titleOf(block)}`, description: session.isOwn(block) ? `${text}, edited by you` : text, block };
        }),
      ];
    });
    const pick = vscode.window.createQuickPick<vscode.QuickPickItem & { block?: Block }>();
    pick.items = items;
    pick.placeholder = 'Go to block';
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

  const actions = {
    reading(blockId: string): void {
      const block = current?.findBlock(blockId);
      if (block) follow({ kind: 'block', path: block.path, block });
    },

    async propose(blockId: string): Promise<void> {
      const block = current?.findBlock(blockId);
      if (block && current?.status(block) !== 'ok') await edits.start(block, vscode.ViewColumn.Beside);
    },

    /** Takes back the OK, or the edit that led to it. */
    async undo(blockId: string): Promise<void> {
      const block = current?.findBlock(blockId);
      if (!current || !block) return;
      const own = current.ownOf(block);
      if (own?.edit) await undoEdit(own, block);
      else current.withdrawApproval(block.id);
    },

    switchMode: (threadId: string) => current?.switchMode(threadId),
    removeCode: (threadId: string) => current?.removeCode(threadId),

    async approve(blockId: string, where: Surface = 'panel'): Promise<void> {
      if (!current) return;
      const block = current.findBlock(blockId);
      if (block && current.threadsOf(block).some((thread) => thread.state === 'draft')) {
        const confirm = 'OK and Delete Draft';
        const answer = await vscode.window.showWarningMessage(
          'This block has an unsent draft.',
          { modal: true, detail: 'OK deletes the draft, so it will not reach the agent.' },
          confirm,
        );
        if (answer !== confirm) return;
      }
      if (!current.approve(blockId)) {
        void vscode.window.showWarningMessage('The code has changed in the meantime. Read the new version.');
        return;
      }
      const next = current.nextToReview(blockId);
      if (next) await show(next, where);
      else if (where === 'editor') {
        void vscode.window.setStatusBarMessage(
          current.drafts.length > 0 ? '$(check) Nothing left to read. Your drafts are ready to send.' : '$(check) Everything is OK.',
          6000,
        );
      }
    },

    async openFile(blockId: string): Promise<void> {
      const block = current?.findBlock(blockId);
      if (!current || !block) return;
      if (block.kind === 'code' && fitsEditor(current.findFile(block.path))) {
        await editors.open(block, vscode.ViewColumn.Beside);
        return;
      }
      const uri = vscode.Uri.file(path.join(current.repository.root, block.path));
      const first = block.lines.find((line) => line.kind === 'added')?.newNo ?? block.newStart;
      const line = Math.max(0, first - 1);
      try {
        // `vscode.open` also handles images and other binary files.
        await vscode.commands.executeCommand('vscode.open', uri, {
          viewColumn: vscode.ViewColumn.Beside,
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
        void vscode.window.showInformationMessage('Nothing to send. Comment on a block or propose code first.');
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
      const block = current?.blockOf(thread);
      if (block) await show(block);
      else await panel.open(thread.track.path);
    },

    async review(): Promise<void> {
      await current?.refresh();
      const next = current?.nextToReview() ?? current?.snapshot.files[0]?.blocks[0];
      if (next) await show(next);
      else void vscode.window.showInformationMessage('There is nothing to review.');
    },

    async pickScope(): Promise<void> {
      if (current) await pickScope(current);
    },
  };

  const panel = new ReviewPanel(context.extensionUri, () => current, actions);
  const recap = new RecapPage(context.extensionUri, () => current, actions);

  function render(): void {
    provider.show(current);
    okProvider.show(current);
    const { done, total } = current?.progress() ?? { done: 0, total: 0 };
    const drafts = current?.drafts.length ?? 0;
    view.description = current ? `${current.scopeLabel}${total > 0 ? ` · ${done}/${total}` : ''}` : '';
    okView.description = done > 0 ? String(done) : '';
    view.badge =
      total > done ? { value: total - done, tooltip: `${total - done} ${total - done === 1 ? 'block is' : 'blocks are'} not OK yet` } : undefined;
    const lines = [
      current?.error,
      total > 0 && done === total && '✓ Everything is OK.',
    ].filter(Boolean);
    view.message = lines.join('\n');
    for (const [key, value] of Object.entries({
      state: current ? 'ready' : 'none',
      hasDrafts: drafts > 0,
      hasGenerated: current?.snapshot.files.some((file) => file.generated && file.blocks.some((block) => current?.status(block) !== 'ok')) ?? false,
      empty: current !== null && current.loaded && total === 0,
    })) {
      void vscode.commands.executeCommand('setContext', `racoon.${key}`, value);
    }
    editors.update();
    comments.update();
    void panel.update();
    recap.update();
    // A block that has just become OK is now in the other list.
    follow();
  }

  async function step(by: 1 | -1, from: unknown): Promise<void> {
    await editors.step(by, from);
    // A click on an arrow may take the keyboard away from the code.
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }

  /** Runs an editor command on the block it was given or on the one at the cursor. */
  function onBlock(run: (block: Block, session: ReviewSession) => unknown) {
    return async (argument?: unknown) => {
      const block = editors.target(argument);
      if (block && current) await run(block, current);
      else void vscode.window.setStatusBarMessage('Put the cursor in a highlighted block first.', 4000);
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
      void vscode.window.setStatusBarMessage('This block is OK. Undo the OK first.', 4000);
      return undefined;
    });
  }

  type CommentItem = vscode.CommentThread | ShownComment;
  function onThread(run: (threadId: string) => unknown) {
    return async (item: CommentItem) => {
      const id = comments.threadIdOf(item);
      if (id) await run(id);
    };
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

  async function start(): Promise<void> {
    void vscode.commands.executeCommand('setContext', 'racoon.state', 'loading');
    try {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        if (folder.uri.scheme !== 'file' || !context.storageUri) continue;
        const repository = await findRepository(folder.uri.fsPath);
        if (!repository) continue;
        const name = createHash('sha256').update(repository.root).digest('hex').slice(0, 16);
        const store = new Store(path.join(context.storageUri.fsPath, `review-${name}.json`));
        const { state, damagedCopy } = await store.load();
        if (damagedCopy) {
          void vscode.window.showWarningMessage(
            `The review data was damaged and starts from scratch. The old copy is at ${damagedCopy}`,
          );
        }
        const session = new ReviewSession(repository, state, store);
        current = session;
        context.subscriptions.push(
          { dispose: session.onChange(render) },
          ...watch(session),
        );
        await session.refresh();
        return;
      }
      render();
    } catch (error) {
      render();
      void vscode.window.showErrorMessage(`Racoon could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  context.subscriptions.push(
    view,
    okView,
    okView.onDidChangeVisibility(({ visible }) => {
      revealed = '';
      if (visible) follow();
    }),
    vscode.window.registerFileDecorationProvider(rowColors),
    view.onDidChangeVisibility(({ visible }) => {
      revealed = '';
      if (visible) follow();
    }),
    panel,
    recap,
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
      if (block) await show(block);
      else await panel.open(file);
    }),
    command('racoon.useEditor', () => setSurface('editor')),
    command('racoon.usePanel', () => setSurface('panel')),
    command('racoon.nextBlock', (from?: unknown) => step(1, from)),
    command('racoon.previousBlock', (from?: unknown) => step(-1, from)),
    command('racoon.goToBlock', goToBlock),
    command('racoon.block.ok', onFinished((block) => actions.approve(block.id, 'editor'))),
    command('racoon.block.undo', onFinished((block) => actions.undo(block.id))),
    command('racoon.block.comment', onOpen(async (block) => {
      if (editors.isWriting(block)) {
        void vscode.window.setStatusBarMessage(UNFINISHED, 4000);
        return;
      }
      await editors.open(block);
      await comments.write(block);
    })),
    command('racoon.block.propose', onOpen((block) => edits.start(block))),
    command('racoon.write.propose', () => edits.propose('exact')),
    command('racoon.write.sketch', () => edits.propose('sketch')),
    command('racoon.write.file', () => edits.write()),
    command('racoon.write.cancel', () => edits.cancel()),
    command('racoon.block.compare', onBlock(async (block, session) => {
      if (session.findFile(block.path)?.status === 'added') {
        void vscode.window.setStatusBarMessage('This file is new; there is no old version.', 4000);
      } else await editors.compare(block);
    })),
    command('racoon.commentFile', async (argument?: Node | vscode.Uri) => {
      const editor = vscode.window.activeTextEditor;
      const name =
        argument && 'kind' in argument ? argument.path : editor && editors.fileOf(editor.document.uri)?.path;
      const file = name === undefined ? undefined : current?.findFile(name);
      if (!file) {
        void vscode.window.showInformationMessage('Open a file from the list first.');
        return;
      }
      if (current?.isFileOk(file.path) && !current.fileThreads(file.path).some((thread) => thread.state === 'draft')) {
        void vscode.window.setStatusBarMessage('This file is OK. Undo the OK first.', 4000);
        return;
      }
      const inEditor = editor && editors.fileOf(editor.document.uri) === file;
      if (!fitsEditor(file) || (surface === 'panel' && !inEditor)) {
        await panel.commentOnFile(file.path);
        return;
      }
      if (!inEditor) await vscode.window.showTextDocument(editors.uriOf(file.path));
      await comments.writeOnFile(file.path);
    }),
    command('racoon.comment.create', (reply: vscode.CommentReply) => comments.create(reply)),
    command('racoon.comment.save', (comment: ShownComment) => comments.save(comment)),
    command('racoon.comment.cancel', (comment: ShownComment) => comments.cancel(comment)),
    command('racoon.comment.edit', onThread((id) => {
      const draft = current?.drafts.find((thread) => thread.id === id);
      if (draft) comments.edit(draft);
    })),
    command('racoon.comment.delete', onThread((id) => current?.discard(id))),
    command('racoon.comment.dismiss', onThread((id) => current?.discard(id))),
    command('racoon.comment.resend', onThread((id) => current?.resend(id))),
    command('racoon.comment.editCode', onThread(async (id) => {
      const draft = current?.drafts.find((thread) => thread.id === id);
      const block = draft && current?.blockOf(draft);
      if (block) await edits.start(block);
    })),
    command('racoon.comment.apply', onThread((id) => actions.apply(id))),
    command('racoon.comment.removeCode', onThread(actions.removeCode)),
    command('racoon.comment.mode', onThread(actions.switchMode)),
    command('racoon.withdraw', async (node: Node) => {
      if (node.kind === 'block') await actions.undo(node.block.id);
    }),
    command('racoon.list.ok', (node?: Node, selected?: Node[]) => {
      const rows = rowsOf(view, node, selected);
      return approveAll(blocksOf(rows, provider), nameOf(rows));
    }),
    command('racoon.list.undo', (node?: Node, selected?: Node[]) => {
      current?.withdrawAll(blocksOf(rowsOf(okView, node, selected), okProvider));
    }),
    command('racoon.list.okGenerated', () => {
      const files = current?.snapshot.files.filter((file) => file.generated) ?? [];
      return approveAll(files.flatMap((file) => file.blocks), 'generated files');
    }),
    command('racoon.list.openFile', async (node: Node) => {
      if (current?.findFile(node.path)?.status === 'deleted') {
        await panel.open(node.path);
        return;
      }
      const uri = vscode.Uri.file(path.join(current!.repository.root, node.path));
      await vscode.commands.executeCommand('vscode.open', uri);
    }),
    command('racoon.viewAsTree', () => setLayout('tree')),
    command('racoon.viewAsList', () => setLayout('list')),
    command('racoon.send', actions.send),
    command('racoon.recap', actions.recap),
    command('racoon.pickScope', actions.pickScope),
    command('racoon.refresh', () => (current ? current.refresh() : start())),
  );

  void vscode.commands.executeCommand('setContext', 'racoon.surface', surface);
  void vscode.commands.executeCommand('setContext', 'racoon.layout', layout);
  return { changesView: view, okView, panel, recap, editors, edits, started: start(), session: () => current };
}

/** Refreshes the list when files or commits change. */
function watch(session: ReviewSession): vscode.Disposable[] {
  let timer: NodeJS.Timeout | undefined;
  const refresh = () => {
    // Not restarted by later events: a long build would postpone it forever.
    timer ??= setTimeout(() => {
      timer = undefined;
      void session.refresh();
    }, REFRESH_DELAY);
  };
  const { root, gitDir } = session.repository;
  const inGitDir = path.join(root, '.git') + path.sep;
  const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
  const commits = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(gitDir), '{HEAD,logs/HEAD}'),
  );
  const onFile = (uri: vscode.Uri) => {
    if (!uri.fsPath.toLowerCase().startsWith(inGitDir.toLowerCase())) refresh();
  };
  return [
    files, commits,
    files.onDidChange(onFile), files.onDidCreate(onFile), files.onDidDelete(onFile),
    commits.onDidChange(refresh), commits.onDidCreate(refresh),
    vscode.window.onDidChangeWindowState((state) => state.focused && refresh()),
    { dispose: () => clearTimeout(timer) },
  ];
}

export async function deactivate(): Promise<void> {
  await current?.flush();
  current = null;
}
