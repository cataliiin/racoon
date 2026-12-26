import * as vscode from 'vscode';
import type { ReviewSession } from '../../session/session.ts';
import { colorsOf, linesAround } from '../../session/view/around.ts';
import { fileNextTo } from '../../session/view/files.ts';
import { Highlighter } from '../../session/view/highlighter.ts';
import { mediaOf } from '../../session/view/media.ts';
import { panelState } from '../../session/view/panelState.ts';
import { isReviewView, type ReviewView } from '../../shared/codeView.ts';
import type { PanelState, ToExtension, ToPanel } from '../../shared/protocol.ts';
import type { KeyAction } from '../../shared/shortcuts.ts';
import { createPage } from './page.ts';
import type { Shortcuts } from '../shortcuts.ts';
import { noMore, stopsAtOk } from '../editor/editorReview.ts';

interface PanelActions {
  /** The block being read, also when the page is shown again. */
  reading(blockId: string): void;
  approve(blockId: string): Promise<void>;
  undo(blockId: string): Promise<void>;
  undoLast(): Promise<void>;
  /** Goes to a block that changed after a comment; false when all of them were shown already. */
  nextAnswer(after: string | null): Promise<boolean>;
  openFile(blockId: string): Promise<void>;
  revert(blockId: string): Promise<void>;
  apply(threadId: string): Promise<void>;
  propose(blockId: string): Promise<void>;
  discard(threadId: string): void;
  goToCode(threadId: string): Promise<void>;
  recap(): Promise<void>;
  pickScope(): Promise<void>;
}

function preferredView(): ReviewView {
  const view: unknown = vscode.workspace.getConfiguration('racoon').get('codeView');
  return isReviewView(view) ? view : 'changes';
}

function prefersPreview(): boolean {
  return vscode.workspace.getConfiguration('racoon').get('previewMarkdown') !== false;
}

/** The page where one file is read, block after block. */
export class ReviewPanel {
  readonly #extensionUri: vscode.Uri;
  readonly #session: () => ReviewSession | null;
  readonly #actions: PanelActions;
  readonly #shortcuts: Shortcuts;
  readonly #highlighter = new Highlighter();
  #panel: vscode.WebviewPanel | null = null;
  #path: string | null = null;
  #focus: { readonly blockId: string; readonly threadId?: string } | null = null;
  #commentFile = false;
  #write: string | null = null;
  #active: string | null = null;
  #ready = false;
  #focused = false;
  #version = 0;
  /** The file that could not be shown last time. */
  #failed: string | null | undefined;
  #view = preferredView();
  /** The file whose old code is shown, until another one is opened. */
  #oldOf: string | null = null;
  #preview = prefersPreview();
  /** Choices made in the page that are still on their way to the settings. */
  #savingView = 0;

  constructor(
    extensionUri: vscode.Uri,
    session: () => ReviewSession | null,
    actions: PanelActions,
    shortcuts: Shortcuts,
  ) {
    this.#extensionUri = extensionUri;
    this.#session = session;
    this.#actions = actions;
    this.#shortcuts = shortcuts;
  }

  /** True once the page has loaded and asked for its content. */
  get ready(): boolean {
    return this.#ready;
  }

  get visible(): boolean {
    return this.#panel?.visible ?? false;
  }

  /** True while keys pressed by the user are about this page. */
  get focused(): boolean {
    return this.#focused;
  }

  press(action: KeyAction): void {
    this.#post({ type: 'key', action });
  }

  showHints(): void {
    if (this.#ready) this.#post({ type: 'hints', hints: this.#shortcuts.hints() });
  }

  #setFocused(on: boolean): void {
    this.#focused = on;
    void vscode.commands.executeCommand('setContext', 'racoon.panelFocused', on);
  }

  /** Opens the file with the comment about all of it ready to be written. */
  async commentOnFile(path: string): Promise<void> {
    this.#commentFile = true;
    this.#oldOf = null;
    await this.open(path);
  }

  /** Opens the block with its code ready to be written. */
  async writeCode(path: string, blockId: string): Promise<void> {
    this.#write = blockId;
    this.#oldOf = null;
    await this.open(path, blockId);
  }

  /** @param threadId the comment to show, when it is not under its block */
  async open(path: string, blockId?: string, threadId?: string): Promise<void> {
    this.#path = path;
    this.#focus = blockId === undefined ? null : { blockId, ...(threadId !== undefined && { threadId }) };
    if (this.#panel) this.#panel.reveal(undefined, false);
    else this.#create();
    await this.update();
  }

  /** Follows the setting, unless it is only catching up with the page. */
  async followView(): Promise<void> {
    if (this.#savingView > 0 || (preferredView() === this.#view && prefersPreview() === this.#preview)) return;
    this.#view = preferredView();
    this.#preview = prefersPreview();
    await this.update();
  }

  /** The page shows its choice already; this remembers it. */
  async #remember(name: 'codeView' | 'previewMarkdown', value: ReviewView | boolean): Promise<void> {
    const settings = vscode.workspace.getConfiguration('racoon');
    const inWorkspace = settings.inspect(name)?.workspaceValue !== undefined;
    this.#savingView++;
    try {
      await settings.update(name, value, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
    } finally {
      this.#savingView--;
    }
  }

  /** Shows the current state, if the page is open. */
  async update(): Promise<void> {
    const session = this.#session();
    if (!this.#panel || !this.#ready || !session) return;
    const version = ++this.#version;
    // Written by hand, the setting can hold anything.
    const asked = Number(vscode.workspace.getConfiguration('racoon').get('contextLines'));
    const context = Number.isInteger(asked) ? Math.min(Math.max(asked, 0), 50) : undefined;
    let state: PanelState;
    try {
      state = await panelState(session, this.#highlighter, this.#path, context, stopsAtOk(), this.#view, this.#preview);
    } catch (error) {
      // Said once for each file: this runs again after every change.
      if (this.#failed !== this.#path) {
        void vscode.window.showErrorMessage(`Racoon could not show ${this.#path ?? 'the review'}: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.#failed = this.#path;
      return;
    }
    this.#failed = undefined;
    // A newer update has started in the meantime.
    if (version !== this.#version || !this.#panel) return;
    this.#path = state.file?.path ?? this.#path;
    if (this.#oldOf !== this.#path) this.#oldOf = null;
    if (this.#oldOf !== null) state = { ...state, view: 'old' };
    this.#panel.title = state.file ? `Racoon: ${state.file.path.split('/').at(-1)}` : 'Racoon';
    this.#post({ type: 'state', state });
    if (this.#focus) this.#post({ type: 'focus', ...this.#focus });
    this.#focus = null;
    if (this.#commentFile) this.#post({ type: 'commentFile' });
    this.#commentFile = false;
    if (this.#write) this.#post({ type: 'write', blockId: this.#write });
    this.#write = null;
  }

  dispose(): void {
    this.#panel?.dispose();
  }

  #post(message: ToPanel): void {
    void this.#panel?.webview.postMessage(message);
  }

  #create(): void {
    const panel = createPage(this.#extensionUri, 'racoon.review', 'Racoon', 'webview');
    this.#panel = panel;
    this.#ready = false;
    panel.webview.onDidReceiveMessage((message: ToExtension) => {
      this.#receive(message).catch((error: Error) => {
        void vscode.window.showErrorMessage(`Racoon: ${error.message}`);
      });
    });
    panel.onDidChangeViewState(() => {
      if (!panel.active) this.#setFocused(false);
      if (panel.active && this.#active) this.#actions.reading(this.#active);
    });
    panel.onDidDispose(() => {
      this.#active = null;
      this.#oldOf = null;
      this.#panel = null;
      this.#ready = false;
      this.#setFocused(false);
    });
  }

  async #receive(message: ToExtension): Promise<void> {
    if (message.type === 'focused') {
      this.#setFocused(message.on);
      return;
    }
    const session = this.#session();
    if (!session) return;
    switch (message.type) {
      case 'ready':
        this.#ready = true;
        this.showHints();
        return this.update();
      case 'active':
        this.#active = message.blockId;
        return this.#actions.reading(message.blockId);
      case 'view':
        this.#oldOf = message.view === 'old' ? this.#path : null;
        if (message.view === 'old' || message.view === this.#view) return;
        this.#view = message.view;
        return this.#remember('codeView', message.view);
      case 'preview':
        this.#preview = message.on;
        return this.#remember('previewMarkdown', message.on);
      case 'media': {
        const { path, version } = message;
        this.#post({ type: 'media', path, version, ...(await mediaOf(session, path)) });
        return;
      }
      case 'approve': return this.#actions.approve(message.blockId);
      case 'withdraw': return this.#actions.undo(message.blockId);
      case 'undoLast': return this.#actions.undoLast();
      case 'revert': return this.#actions.revert(message.blockId);
      case 'colors': {
        const { blockId, code, above, below } = message;
        const block = session.findBlock(blockId);
        if (block) this.#post({ type: 'colors', blockId, code, lines: await colorsOf(session, block, code, above, below) });
        return;
      }
      case 'around': {
        const { blockId, above, below } = message;
        const block = session.findBlock(blockId);
        this.#post({ type: 'around', blockId, around: block ? await linesAround(session, block, above, below) : null });
        return;
      }
      case 'code':
        session.saveCode(message.blockId, message.code, message.threadId ?? undefined, message.outside, message.version);
        return;
      case 'writeCode': {
        session.saveCode(message.blockId, message.code, message.threadId ?? undefined, message.outside, message.version);
        const block = session.findBlock(message.blockId);
        const draft = session.drafts.find((thread) => thread.id === message.threadId) ??
          (block && session.draftOf(block));
        if (draft?.code !== undefined) return this.#actions.apply(draft.id);
        void vscode.window.showInformationMessage('Nothing to write: the code is the same as in the file.');
        return;
      }
      case 'open': return this.#actions.openFile(message.blockId);
      case 'draft':
        session.saveComment(message.blockId, message.comment, message.threadId ?? undefined);
        return;
      case 'lineDraft':
        session.saveLineDraft(message.blockId, message.lines, message.comment, message.threadId);
        return;
      case 'comment': return session.editDraft(message.threadId, message.comment);
      case 'goToCode': return this.#actions.goToCode(message.threadId);
      case 'propose': return this.#actions.propose(message.blockId);
      case 'fileDraft':
        session.saveFileDraft(message.path, message.comment, message.threadId ?? undefined);
        return;
      case 'discard': return this.#actions.discard(message.threadId);
      case 'acknowledge': return session.acknowledge(message.threadId);
      case 'resend': return session.resend(message.threadId);
      case 'apply': return this.#actions.apply(message.threadId);
      case 'recap': return this.#actions.recap();
      case 'scope': return this.#actions.pickScope();
      case 'clearFilter': return session.setFilter([]);
      case 'nothingActive': {
        const key = this.#shortcuts.hints().next;
        void vscode.window.setStatusBarMessage(`Choose a block first: click it${key ? ` or press ${key}` : ''}.`, 5000);
        return;
      }
      case 'nextFile': return this.#step(session, 1);
      case 'previousFile': return this.#step(session, -1);
      case 'nextAnswer':
        if (await this.#actions.nextAnswer(this.#active)) return;
        // The page did not know yet that there are none left.
        await this.update();
        this.#post({ type: 'key', action: 'next' });
    }
  }

  async #step(session: ReviewSession, by: 1 | -1): Promise<void> {
    const next = fileNextTo(session, this.#path, by, stopsAtOk());
    if (next) await this.open(next.path, next.blockId);
    else void vscode.window.setStatusBarMessage(noMore('block', by), 3000);
  }
}
