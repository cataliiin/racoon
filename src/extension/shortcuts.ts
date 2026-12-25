import * as vscode from 'vscode';
import { effectiveKeys, type Keybinding, keyLabel, parseLooseJson } from '../core/util/keybindings.ts';
import { type Hints, type KeyAction, SHORTCUTS } from '../shared/shortcuts.ts';

const mac = process.platform === 'darwin';

/** Knows which keys to show. VS Code itself decides what they do. */
export class Shortcuts {
  readonly #defaults: readonly Keybinding[];
  readonly #file: vscode.Uri | null;
  readonly #changed = new vscode.EventEmitter<void>();
  readonly #disposables: vscode.Disposable[] = [this.#changed];
  #keys: ReadonlyMap<string, string>;

  readonly onChange = this.#changed.event;

  constructor(context: vscode.ExtensionContext) {
    const { contributes } = context.extension.packageJSON as { contributes: { keybindings: Keybinding[] } };
    this.#defaults = contributes.keybindings;
    this.#keys = effectiveKeys(this.#defaults, [], mac);
    // On a remote machine the file is on the other computer; the defaults are the best guess.
    this.#file = vscode.env.remoteName ? null : vscode.Uri.joinPath(context.globalStorageUri, '..', '..', 'keybindings.json');
    if (this.#file) {
      const folder = vscode.Uri.joinPath(this.#file, '..');
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, 'keybindings.json'));
      const read = () => void this.#read();
      this.#disposables.push(watcher, watcher.onDidChange(read), watcher.onDidCreate(read), watcher.onDidDelete(read));
    }
    this.#disposables.push(vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('racoon.shortcuts')) this.#changed.fire();
    }));
    void this.#read();
  }

  dispose(): void {
    for (const item of this.#disposables) item.dispose();
  }

  /** Empty when the command has no key, or the user does not want to see it. */
  hint(action: KeyAction): string {
    const settings = vscode.workspace.getConfiguration('racoon.shortcuts');
    if (!settings.get('enabled', true) || !settings.get('showHints', true)) return '';
    const key = this.#keys.get(SHORTCUTS[action]);
    return key === undefined ? '' : keyLabel(key, mac);
  }

  /** A tooltip with the key at its end. */
  tip(text: string, action: KeyAction): string {
    const key = this.hint(action);
    return key ? `${text} (${key})` : text;
  }

  hints(): Hints {
    const all = (Object.keys(SHORTCUTS) as KeyAction[]).map((action) => [action, this.hint(action)] as const);
    return Object.fromEntries(all.filter(([, key]) => key !== ''));
  }

  async #read(): Promise<void> {
    if (!this.#file) return;
    let user: unknown = [];
    try {
      user = parseLooseJson(new TextDecoder().decode(await vscode.workspace.fs.readFile(this.#file)));
    } catch {
      // Missing, or half written; the next change brings it back.
    }
    this.#keys = effectiveKeys(this.#defaults, user, mac);
    this.#changed.fire();
  }
}
