import type * as vscode from 'vscode';
import type { ChangesProvider, Node, Part, Place } from './changesView.ts';

/** Keeps the list at the block being read, in the panel or in an editor. */
export class ListFollower {
  readonly #provider: ChangesProvider;
  readonly #lists: Readonly<Record<Part, vscode.TreeView<Node>>>;
  #reading: Place | null = null;
  #revealed = '';
  #revealing = false;

  constructor(provider: ChangesProvider, lists: Readonly<Record<Part, vscode.TreeView<Node>>>) {
    this.#provider = provider;
    this.#lists = lists;
  }

  follow(place: Place | null = this.#reading): void {
    this.#reading = place;
    if (!this.#revealing) void this.#catchUp();
  }

  /** The list was hidden, or made again, so nothing is selected in it. */
  forget(): void {
    this.#revealed = '';
  }

  /** One at a time, or an older one could finish last and win. */
  async #catchUp(): Promise<void> {
    this.#revealing = true;
    // It fails when the list changes meanwhile, so it gets a few more tries.
    for (let failures = 0; failures < 5; ) {
      const reading = this.#reading;
      const node = reading && this.#provider.find(reading);
      const list = this.#lists[node?.part === 'ok' ? 'ok' : 'open'];
      // Revealing in a hidden or folded list would open it.
      if (!reading || !node || !list.visible) break;
      const key = `${node.part}:${reading.blockId ?? reading.path}`;
      if (key === this.#revealed) break;
      this.#revealed = key;
      try {
        await list.reveal(node, { select: true, focus: false });
      } catch {
        failures += 1;
        this.#revealed = '';
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    this.#revealing = false;
  }
}
