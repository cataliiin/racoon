import * as vscode from 'vscode';
import type { Categories } from '../../session/rules/categories.ts';
import { DEFAULT_CATEGORIES } from '../../session/rules/defaultCategories.ts';
import type { ReviewSession } from '../../session/session.ts';
import { listedPaths } from '../../session/view/files.ts';
import type { FromCategories, ToCategories } from '../../shared/protocol.ts';
import { createPage } from './page.ts';

/** The page where the kinds of files are defined, with the files each rule catches. */
export class CategoriesPage {
  readonly #extensionUri: vscode.Uri;
  readonly #categories: Categories;
  readonly #session: () => ReviewSession | null;
  readonly #open: (path: string) => Promise<void>;
  #panel: vscode.WebviewPanel | null = null;
  #ready = false;
  #show: string | null | undefined;
  #seen = 0;
  #version = 0;
  /** Changes are made in the order they come. */
  #queue: Promise<void> = Promise.resolve();

  constructor(extensionUri: vscode.Uri, categories: Categories, session: () => ReviewSession | null, open: (path: string) => Promise<void>) {
    this.#extensionUri = extensionUri;
    this.#categories = categories;
    this.#session = session;
    this.#open = open;
  }

  /** Where the rules are kept. */
  get folder(): string {
    return this.#categories.folder;
  }

  get ready(): boolean {
    return this.#ready;
  }

  /** Opens the page, at a category if one is given; null starts a new one. */
  open(id?: string | null): void {
    this.#show = id;
    if (this.#panel) {
      this.#panel.reveal(undefined, false);
      if (this.#ready) void this.update();
      return;
    }
    const panel = createPage(this.#extensionUri, 'racoon.categories', 'Racoon: Categories', 'categories');
    this.#panel = panel;
    this.#seen = 0;
    panel.webview.onDidReceiveMessage((message: FromCategories) => {
      this.#queue = this.#queue.then(() => this.#receive(message)).catch((error: Error) => {
        void vscode.window.showErrorMessage(`Racoon: ${error.message}`);
      });
    });
    panel.onDidDispose(() => {
      this.#panel = null;
      this.#ready = false;
    });
  }

  async update(): Promise<void> {
    if (!this.#panel || !this.#ready) return;
    const version = ++this.#version;
    const seen = this.#seen;
    const session = this.#session();
    const list = await this.#categories.list();
    const categories = await Promise.all(list.map(async ({ id, name }) => {
      const rules = await this.#categories.rules(id);
      return { id, name, rules, canReset: this.#categories.canReset(id, rules) };
    }));
    // A newer update has started in the meantime.
    if (version !== this.#version) return;
    this.#post({
      type: 'categories',
      state: {
        categories,
        files: (session ? listedPaths(session) : []).map((path) => ({ path, lines: Object.fromEntries(session!.categoriesOf(path)) })),
        missing: DEFAULT_CATEGORIES.filter(({ id }) => !list.some((category) => category.id === id)).map(({ name }) => name),
        seen,
      },
    });
    if (this.#show !== undefined) this.#post({ type: 'show', id: this.#show });
    this.#show = undefined;
  }

  dispose(): void {
    this.#panel?.dispose();
  }

  #post(message: ToCategories): void {
    void this.#panel?.webview.postMessage(message);
  }

  /** The list and the open pages follow at once. */
  async #apply(): Promise<void> {
    const session = this.#session();
    if (session) await session.sortAgain();
    else await this.update();
  }

  async #receive(message: FromCategories): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.#ready = true;
        return this.update();
      case 'rules':
        await this.#categories.write(message.id, message.rules);
        this.#seen = message.change;
        return this.#apply();
      case 'create': {
        const category = await this.#categories.create(message.name);
        if (category) this.#show = category.id;
        return this.#apply();
      }
      case 'rename':
        await this.#categories.rename(message.id, message.name);
        return this.#apply();
      case 'move':
        await this.#categories.move(message.id, message.by);
        return this.#apply();
      case 'restoreDefaults':
        await this.#categories.restoreDefaults();
        return this.#apply();
      case 'delete': {
        const deleted = await this.#categories.remove(message.id);
        await this.#apply();
        if (deleted) this.#offerUndo(`“${deleted.entry.name}” deleted.`, () => this.#categories.restore(deleted));
        return;
      }
      case 'reset': {
        const before = await this.#categories.rules(message.id);
        await this.#categories.reset(message.id);
        await this.#apply();
        this.#offerUndo('The default rules are back.', () => this.#categories.write(message.id, before));
        return;
      }
      case 'openFile':
        await vscode.window.showTextDocument(vscode.Uri.file(this.#categories.fileOf(message.id)), { preview: false });
        return;
      case 'open': return this.#open(message.path);
    }
  }

  #offerUndo(text: string, undo: () => Promise<void>): void {
    void vscode.window.showInformationMessage(text, 'Undo').then(async (answer) => {
      if (answer !== 'Undo') return;
      await undo();
      await this.#apply();
    });
  }
}
