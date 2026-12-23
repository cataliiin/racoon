import * as vscode from 'vscode';
import type { Thread } from '../core/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { recapState } from '../session/viewModel.ts';
import type { FromRecap, ToRecap } from '../shared/protocol.ts';
import { createPage } from './page.ts';

export interface RecapActions {
  copy(): Promise<void>;
  send(): Promise<void>;
  /** Opens the message as a normal document, to change it by hand. */
  openText(): Promise<void>;
  copyLast(): Promise<void>;
  /** Shows the code a draft is about. */
  openThread(thread: Thread): Promise<void>;
  editCode(blockId: string): Promise<void>;
  review(): Promise<void>;
}

/** The page where the message is checked and put together before it leaves. */
export class RecapPage {
  readonly #extensionUri: vscode.Uri;
  readonly #session: () => ReviewSession | null;
  readonly #actions: RecapActions;
  #panel: vscode.WebviewPanel | null = null;
  #ready = false;

  constructor(extensionUri: vscode.Uri, session: () => ReviewSession | null, actions: RecapActions) {
    this.#extensionUri = extensionUri;
    this.#session = session;
    this.#actions = actions;
  }

  /** True once the page has loaded and asked for its content. */
  get ready(): boolean {
    return this.#ready;
  }

  get active(): boolean {
    return this.#panel?.active ?? false;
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
    panel.onDidDispose(() => {
      this.#panel = null;
      this.#ready = false;
    });
  }

  update(): void {
    const session = this.#session();
    if (!this.#panel || !this.#ready || !session) return;
    const message: ToRecap = { type: 'recap', state: recapState(session) };
    void this.#panel.webview.postMessage(message);
  }

  dispose(): void {
    this.#panel?.dispose();
  }

  async #receive(message: FromRecap): Promise<void> {
    const session = this.#session();
    if (!session) return;
    const thread = 'threadId' in message ? session.drafts.find((draft) => draft.id === message.threadId) : undefined;
    switch (message.type) {
      case 'ready':
        this.#ready = true;
        return this.update();
      case 'comment': return session.editDraft(message.threadId, message.comment);
      case 'hold': return session.hold(message.threadId, message.held);
      case 'note': return session.setForm({ note: message.note });
      case 'form':
        return message.option === 'keepNote'
          ? session.setForm({}, message.on)
          : session.setForm({ [message.option]: message.on });
      case 'discard': return session.discard(message.threadId);
      case 'acknowledge': return session.acknowledge(message.threadId);
      case 'resend': return session.resend(message.threadId);
      case 'switchMode': return session.switchMode(message.threadId);
      case 'removeCode': return session.removeCode(message.threadId);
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
      case 'review': return this.#actions.review();
    }
  }
}
