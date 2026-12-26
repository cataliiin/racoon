import * as vscode from 'vscode';
import type { RefreshStep, ReviewSession } from '../../session/session.ts';
import { Nose, NOTHING_NEW, restOf, stepView } from '../../session/view/raccoonState.ts';
import type { FromRaccoon, RaccoonPace, RaccoonStep, ToRaccoon } from '../../shared/protocol.ts';
import { fillPage } from './page.ts';

export const RACCOON_VIEW_ID = 'racoon.raccoon';

/** A hidden list keeps its rows, and would show them again for a moment, so an emptied one is hidden only after this. */
const EMPTIES_WITHIN = 300;
/** The list comes even if the page does not start, or never says that the raccoon has left. */
const STARTS_WITHIN = 3000;
const LEAVES_WITHIN = 20_000;

interface Surroundings {
  session(): ReviewSession | null;
  /** The list is on screen. */
  seesList(): boolean;
  /** Takes the rows out of the list, or puts them back. */
  emptyList(on: boolean): void;
  refresh(): Promise<void>;
  pickScope(): Promise<void>;
}

function showsRaccoon(): boolean {
  return vscode.workspace.getConfiguration('racoon').get('showRaccoon') !== false;
}

/** Where the setting is already changed for this project, it is changed there. */
export async function setRaccoon(on: boolean): Promise<void> {
  const settings = vscode.workspace.getConfiguration('racoon');
  const { Global, Workspace } = vscode.ConfigurationTarget;
  await settings.update('showRaccoon', on, settings.inspect('showRaccoon')?.workspaceValue === undefined ? Global : Workspace);
}

/**
 * The raccoon in the place of the list: it sleeps there while the list is empty, and shows the
 * work when the user asks for it. The work itself takes a moment, and showing it takes longer on
 * purpose: it tells what was done. Everything else has the new changes at once, and a click ends the show.
 */
export class RaccoonView implements vscode.WebviewViewProvider {
  readonly #extensionUri: vscode.Uri;
  readonly #around: Surroundings;
  readonly #nose = new Nose();
  #view: vscode.WebviewView | null = null;
  #ready = false;
  /** The raccoon is there instead of the list. */
  #here = false;
  /** It shows some work, until it leaves or goes back to sleep. */
  #showing = false;
  /** The user saw the work of this window once. */
  #seen = false;
  #pace: RaccoonPace = 'full';
  #coming: NodeJS.Timeout | undefined;
  #waiting: NodeJS.Timeout | undefined;
  #listIsEmpty = false;
  #description = '';
  /** Refreshes the user is waiting for. */
  #searches = 0;
  /** What the last refresh did, in order. */
  readonly #steps = new Map<RefreshStep['kind'], RaccoonStep>();
  /** How the show ends; null while the work goes on. */
  #end: ToRaccoon | null = null;
  /** Counts the refreshes, for other words each time. */
  #turn = 0;

  constructor(extensionUri: vscode.Uri, around: Surroundings) {
    this.#extensionUri = extensionUri;
    this.#around = around;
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
      if (message.type === 'pickScope') return void this.#around.pickScope();
      this.#ready = true;
      this.look();
      if (!this.#showing) return this.#follow(null);
      this.#tellAll();
    });
    // A hidden page is thrown away, and asks again when it is back.
    view.onDidChangeVisibility(() => {
      if (view.visible) return;
      this.#ready = false;
      if (this.#showing && this.#end) this.#leave();
    });
    view.onDidDispose(() => {
      this.#view = null;
      this.#ready = false;
    });
    fillPage(view.webview, this.#extensionUri, 'Changes', 'raccoon');
  }

  /** The list is on screen. The first time, the project is read again in front of the user. */
  look(): void {
    if (this.#seen || !this.#around.session() || !showsRaccoon()) return;
    if (this.#searches > 0) this.#begin('full');
    else if (this.#around.session()!.loaded) void this.#around.refresh();
  }

  /** For work the user asked for. `other`: the list will have other changes, so the old ones are not shown again. */
  async search(work: () => Promise<void>, other = false): Promise<void> {
    this.#searches += 1;
    this.#record({ kind: 'compare', base: null });
    // Without a session there may be nothing to read in the folder; the first step tells.
    if (this.#around.session()) this.#beginIfSeen(other);
    try {
      await work();
    } finally {
      this.#searches -= 1;
      if (this.#searches === 0) this.#follow(this.#sniff(true));
    }
  }

  step(step: RefreshStep): void {
    // What is being shown now is about the refresh before.
    if (this.#showing && this.#searches === 0) return;
    this.#record(step);
    if (this.#searches > 0 && !this.#showing) this.#beginIfSeen(false);
    else if (this.#showing) this.#post({ type: 'step', step: this.#steps.get(step.kind)! });
  }

  /** Follows the list. `isEmpty`: it has nothing to show, not even a message. */
  update(isEmpty: boolean, description: string): void {
    this.#listIsEmpty = isEmpty;
    this.#description = description;
    if (this.#view) this.#view.description = description;
    if (this.#searches === 0) this.#follow(this.#sniff(false));
  }

  #record(step: RefreshStep): void {
    if (step.kind === 'compare') {
      this.#steps.clear();
      if (step.base === null) this.#turn += 1;
    }
    this.#steps.set(step.kind, stepView(step, this.#turn));
  }

  #sniff(asked: boolean): string | null {
    const session = this.#around.session();
    return session && this.#nose.sniff(session, asked);
  }

  #follow(news: string | null): void {
    const session = this.#around.session();
    const rest = session?.loaded && this.#listIsEmpty && showsRaccoon() ? restOf(session) : null;
    if (rest) {
      this.#come(true);
      this.#finish({ type: 'rest', rest, news });
      return;
    }
    if (!this.#here) return;
    const working = this.#showing && !this.#end;
    if (this.#showing && !working && this.#end?.type === 'leave' && showsRaccoon()) return;
    // After a click elsewhere, or when something failed, the list is there at once.
    if (!session || session.error || !showsRaccoon() || (!working && (!news || !this.#ready))) return this.#leave();
    if (!working) this.#begin('news');
    const { done, total } = session.progress();
    this.#finish({ type: 'leave', text: news ?? NOTHING_NEW, detail: `${done} of ${total} Ok`, found: news !== null && news !== NOTHING_NEW });
  }

  #beginIfSeen(other: boolean): void {
    if (showsRaccoon() && (this.#view?.visible || this.#around.seesList())) this.#begin(other || !this.#seen ? 'full' : 'quick', other);
  }

  #begin(pace: RaccoonPace, other = false): void {
    this.#pace = pace;
    this.#seen = true;
    this.#showing = true;
    this.#end = null;
    clearTimeout(this.#waiting);
    if (other) this.#around.emptyList(true);
    this.#come(other);
    this.#tellAll();
  }

  #finish(end: ToRaccoon): void {
    clearTimeout(this.#waiting);
    this.#end = end;
    this.#post(end);
    if (end.type === 'rest') this.#showing = this.#showing && !this.#ready;
    else this.#waiting = setTimeout(() => this.#leave(), this.#ready ? LEAVES_WITHIN : STARTS_WITHIN);
  }

  /** For a page that has just started, or for a new show. */
  #tellAll(): void {
    if (!this.#ready) return;
    this.#post({ type: 'start', pace: this.#pace });
    if (this.#pace !== 'news') for (const step of this.#steps.values()) this.#post({ type: 'step', step });
    if (this.#end) this.#finish(this.#end);
  }

  #come(isEmptied: boolean): void {
    if (this.#here) return;
    this.#here = true;
    this.#coming = setTimeout(() => void vscode.commands.executeCommand('setContext', 'racoon.napping', true), isEmptied ? EMPTIES_WITHIN : 0);
  }

  #leave(): void {
    clearTimeout(this.#waiting);
    clearTimeout(this.#coming);
    this.#showing = false;
    this.#end = null;
    this.#here = false;
    this.#around.emptyList(false);
    void vscode.commands.executeCommand('setContext', 'racoon.napping', false);
  }

  #post(message: ToRaccoon): void {
    if (this.#ready) void this.#view?.webview.postMessage(message);
  }
}
