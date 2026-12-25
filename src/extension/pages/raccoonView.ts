import * as vscode from 'vscode';
import type { RefreshStep, ReviewSession } from '../../session/session.ts';
import { Nose, restOf, stepText } from '../../session/view/raccoonState.ts';
import type { FromRaccoon, ToRaccoon } from '../../shared/protocol.ts';
import { fillPage } from './page.ts';

export const RACCOON_VIEW_ID = 'racoon.raccoon';

/** A project that is read faster than this shows its list at once, without the raccoon passing by. */
const PATIENCE = 400;
/** A hidden list keeps its rows, and would show them again for a moment, so it is hidden only once it is empty. */
const EMPTIES_WITHIN = 300;
/** The list comes even if the page never says that the raccoon has left. */
const LEAVES_WITHIN = 5000;

export function showsRaccoon(): boolean {
  return vscode.workspace.getConfiguration('racoon').get('showRaccoon') !== false;
}

/** The raccoon that takes the place of the list while there is nothing in it. */
export class RaccoonView implements vscode.WebviewViewProvider {
  readonly #extensionUri: vscode.Uri;
  readonly #session: () => ReviewSession | null;
  readonly #pickScope: () => Promise<void>;
  readonly #nose = new Nose();
  #view: vscode.WebviewView | null = null;
  #ready = false;
  /** The raccoon is there instead of the list. */
  #here = false;
  #coming: NodeJS.Timeout | undefined;
  #leaving: NodeJS.Timeout | null = null;
  #listIsEmpty = false;
  #description = '';
  /** Refreshes the user is waiting for. */
  #searches = 0;
  #step: RefreshStep | null = null;
  #news: string | null = null;

  constructor(extensionUri: vscode.Uri, session: () => ReviewSession | null, pickScope: () => Promise<void>) {
    this.#extensionUri = extensionUri;
    this.#session = session;
    this.#pickScope = pickScope;
  }

  /** True once the page has loaded and asked for its content. */
  get ready(): boolean {
    return this.#ready;
  }

  get here(): boolean {
    return this.#here;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.#view = view;
    this.#ready = false;
    view.description = this.#description;
    view.webview.onDidReceiveMessage((message: FromRaccoon) => {
      if (message.type === 'left') return this.#leave();
      if (message.type === 'pickScope') return void this.#pickScope();
      this.#ready = true;
      if (this.#searches > 0) this.#showStep();
      else this.#follow();
    });
    // A hidden page is thrown away, and asks again when it is back.
    view.onDidChangeVisibility(() => {
      if (view.visible) return;
      this.#ready = false;
      if (this.#leaving) this.#leave();
    });
    view.onDidDispose(() => {
      this.#view = null;
      this.#ready = false;
    });
    fillPage(view.webview, this.#extensionUri, 'Changes', 'raccoon');
  }

  /** For a refresh the user waits for: if the raccoon is there, it searches as long as the work takes. */
  async search(work: () => Promise<void>): Promise<void> {
    this.#searches += 1;
    this.#step = null;
    this.#showStep();
    try {
      await work();
    } finally {
      this.#searches -= 1;
      if (this.#searches === 0) this.#sniff(true);
    }
  }

  step(step: RefreshStep): void {
    if (this.#searches === 0) return;
    this.#step = step;
    this.#showStep();
    const session = this.#session();
    if (step.kind !== 'compare' || !session || session.loaded) return;
    setTimeout(() => {
      if (!session.loaded && session === this.#session() && showsRaccoon()) this.#come();
    }, PATIENCE);
  }

  /** Follows the list. `isEmpty`: it has nothing to show, not even a message. */
  update(isEmpty: boolean, description: string): void {
    this.#listIsEmpty = isEmpty;
    this.#description = description;
    if (this.#view) this.#view.description = description;
    if (this.#searches === 0) this.#sniff(false);
  }

  #sniff(asked: boolean): void {
    const session = this.#session();
    this.#news = session && this.#nose.sniff(session, asked);
    this.#follow();
  }

  #follow(): void {
    const session = this.#session();
    const rest = session?.loaded && this.#listIsEmpty && showsRaccoon() ? restOf(session) : null;
    const news = this.#news;
    this.#news = null;
    if (rest) {
      this.#stay();
      this.#come();
      this.#post({ type: 'rest', rest, news });
    } else if (this.#here && !this.#leaving) {
      // Only what came by itself is worth a show: after a click, the list is there at once.
      if (!news || !this.#ready) return this.#leave();
      this.#post({ type: 'leave', text: news });
      this.#leaving = setTimeout(() => this.#leave(), LEAVES_WITHIN);
    }
  }

  #come(): void {
    if (this.#here) return;
    this.#here = true;
    this.#coming = setTimeout(() => void vscode.commands.executeCommand('setContext', 'racoon.napping', true), EMPTIES_WITHIN);
  }

  #stay(): void {
    if (this.#leaving) clearTimeout(this.#leaving);
    this.#leaving = null;
  }

  #leave(): void {
    this.#stay();
    clearTimeout(this.#coming);
    this.#here = false;
    void vscode.commands.executeCommand('setContext', 'racoon.napping', false);
  }

  #showStep(): void {
    this.#post({ type: 'step', text: stepText(this.#step) });
  }

  #post(message: ToRaccoon): void {
    if (this.#ready) void this.#view?.webview.postMessage(message);
  }
}
