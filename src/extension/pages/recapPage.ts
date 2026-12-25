import * as vscode from 'vscode';
import type { Thread } from '../../core/types.ts';
import type { ReviewSession } from '../../session/session.ts';
import { recapState } from '../../session/view/recapState.ts';
import type { FromRecap, ToRecap } from '../../shared/protocol.ts';
import type { KeyAction } from '../../shared/shortcuts.ts';
import { createPage } from './page.ts';
import type { Shortcuts } from '../shortcuts.ts';

interface RecapActions {
  copy(): Promise<void>;
  send(): Promise<void>;
  /** Opens the message as a normal document, to change it by hand. */
  openText(): Promise<void>;
  copyLast(): Promise<void>;
  discard(threadId: string, offerUndo: boolean): void;
  /** Shows the code a draft is about. */
  openThread(thread: Thread): Promise<void>;
  editCode(blockId: string): Promise<void>;
  review(): Promise<void>;
  /** Asks, then deletes everything not sent yet. */
  discardAll(): Promise<void>;
}

/** The page where the message is checked and put together before it leaves. */
export class RecapPage {
  readonly #extensionUri: vscode.Uri;
  readonly #session: () => ReviewSession | null;
  readonly #actions: RecapActions;
  readonly #shortcuts: Shortcuts;
  #panel: vscode.WebviewPanel | null = null;
  #ready = false;
  #focused = false;

  constructor(extensionUri: vscode.Uri, session: () => ReviewSession | null, actions: RecapActions, shortcuts: Shortcuts) {
    this.#extensionUri = extensionUri;
    this.#session = session;
    this.#actions = actions;
    this.#shortcuts = shortcuts;
  }

  /** True once the page has loaded and asked for its content. */
  get ready(): boolean {
    return this.#ready;
  }

  get active(): boolean {
    return this.#panel?.active ?? false;
  }

  get focused(): boolean {
    return this.#focused;
  }

  press(action: KeyAction): void {
    this.#post({ type: 'key', action });
  }

  showHints(): void {
    if (this.#ready) this.#post({ type: 'hints', hints: this.#shortcuts.hints() });
  }

  #post(message: ToRecap): void {
    void this.#panel?.webview.postMessage(message);
  }

  #setFocused(on: boolean): void {
    this.#focused = on;
    void vscode.commands.executeCommand('setContext', 'racoon.recapFocused', on);
  }

  open(): void {
    if (this.#panel) {
      this.#panel.reveal(undefined, false);
      return;
    }
    const panel = createPage(this.#extensionUri, 'racoon.recap', 'Racoon: Review and Send', 'recap');
    this.#panel = panel;
    panel.webview.onDidReceiveMessage((message: FromRecap) => {
      this.#receive(message).catch((error: Error) => {
        void vscode.window.showErrorMessage(`Racoon: ${error.message}`);
      });
    });
    panel.onDidChangeViewState(() => {
      if (!panel.active) this.#setFocused(false);
    });
    panel.onDidDispose(() => {
      this.#setFocused(false);
      this.#panel = null;
      this.#ready = false;
    });
  }

  update(): void {
    const session = this.#session();
    if (!this.#panel || !this.#ready || !session) return;
    this.#post({ type: 'recap', state: recapState(session) });
  }

  dispose(): void {
    this.#panel?.dispose();
  }

  async #receive(message: FromRecap): Promise<void> {
    if (message.type === 'focused') {
      this.#setFocused(message.on);
      return;
    }
    const session = this.#session();
    if (!session) return;
    const thread = 'threadId' in message ? session.drafts.find((draft) => draft.id === message.threadId) : undefined;
    switch (message.type) {
      case 'ready':
        this.#ready = true;
        this.showHints();
        return this.update();
      case 'comment': return session.editDraft(message.threadId, message.comment);
      case 'hold': return session.hold(message.threadId, message.held);
      case 'note': return session.setForm({ note: message.note });
      case 'form':
        return message.option === 'keepNote'
          ? session.setForm({}, message.on)
          : session.setForm({ [message.option]: message.on });
      case 'discard': return this.#actions.discard(message.threadId, true);
      case 'acknowledge': return session.acknowledge(message.threadId);
      case 'resend': return session.resend(message.threadId);
      case 'open': return thread && this.#actions.openThread(thread);
      case 'editCode': {
        const block = thread && session.blockOf(thread);
        return block && this.#actions.editCode(block.id);
      }
      case 'takeBack': return session.takeBack();
      case 'copy': return this.#actions.copy();
      case 'send': return this.#actions.send();
      case 'openText': return this.#actions.openText();
      case 'copyLast': return this.#actions.copyLast();
      case 'discardAll': return this.#actions.discardAll();
      case 'review': return this.#actions.review();
    }
  }
}
