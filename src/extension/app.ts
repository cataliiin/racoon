import type * as vscode from 'vscode';
import type { Thread } from '../core/types.ts';
import type { Categories } from '../session/rules/categories.ts';
import type { ReviewSession } from '../session/session.ts';
import type { OwnBlock } from '../session/store.ts';
import type { CodeEdits } from './editor/codeEdits.ts';
import type { EditorComments } from './editor/editorComments.ts';
import type { EditorReview } from './editor/editorReview.ts';
import type { ChangesProvider, Node, Part, Place } from './list/changesView.ts';
import type { CategoriesPage } from './pages/categoriesPage.ts';
import type { ReviewPanel } from './pages/panel.ts';
import type { RecapPage } from './pages/recapPage.ts';
import type { Shortcuts } from './shortcuts.ts';

/** Where blocks are read: in Racoon's own page or in normal editors. */
export type Surface = 'panel' | 'editor';

export const UNFINISHED = 'Finish your version first: propose it, write it to the file or cancel it.';

/** Something Undo can take back after the user has moved on to another block. */
export interface Decision {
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

/** What the actions work with. The parts are made one after the other at startup, so none is used before that ends. */
export interface App {
  readonly context: vscode.ExtensionContext;
  /** The review of the open project; null until there is one. */
  readonly current: ReviewSession | null;
  surface: Surface;
  /** What Undo takes back, the last one first. */
  readonly decisions: Decision[];
  readonly provider: ChangesProvider;
  readonly lists: Readonly<Record<Part, vscode.TreeView<Node>>>;
  readonly shortcuts: Shortcuts;
  readonly editors: EditorReview;
  readonly comments: EditorComments;
  readonly edits: CodeEdits;
  readonly panel: ReviewPanel;
  readonly recap: RecapPage;
  readonly categories: Categories;
  readonly categoriesPage: CategoriesPage;
  /** Selects in the list what is being read. */
  follow(place: Place): void;
}
