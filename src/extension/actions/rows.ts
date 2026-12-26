import path from 'node:path';
import * as vscode from 'vscode';
import type { Block } from '../../core/types.ts';
import { type Category, CATEGORY_FILE, OTHER } from '../../session/rules/categories.ts';
import type { Ignorable } from '../../session/rules/ignoreRules.ts';
import { type App, UNFINISHED } from '../app.ts';
import { addToCategory } from '../list/categoryPicker.ts';
import type { Node, Part } from '../list/changesView.ts';
import { keyOf } from '../watch.ts';

/** What the lists do with the rows that were chosen: ignore rules and categories. */
export function rowActions(app: App) {
  /** The rows a list command is about: the selection, when the row is a part of it. */
  function rowsOf(part: Part, node?: Node, selected?: readonly Node[]): readonly Node[] {
    const selection = selected ?? app.lists[part].selection;
    return (!node ? selection : selection.includes(node) ? selection : [node]).filter((row) => row.kind !== 'filter');
  }

  function blocksOf(rows: readonly Node[]): Block[] {
    const blocks = rows.flatMap((row) => app.provider.blocksOf(row));
    return [...new Map(blocks.map((block) => [block.id, block])).values()].filter((block) => !app.editors.isWriting(block));
  }

  function nameOf(rows: readonly Node[]): string {
    const [row] = rows;
    return rows.length !== 1 || !row ? 'the selection' : row.kind === 'folder' ? row.folder.name : path.posix.basename(row.path);
  }

  function itemsOf(rows: readonly Node[]): Ignorable[] {
    return rows.filter((row) => row.kind === 'file' || row.kind === 'folder')
      .map((row) => ({ path: row.path, folder: row.kind === 'folder' }));
  }

  /** The files and folders of some rows; nothing when the rules are open with unsaved changes. */
  function toIgnore(rows: readonly Node[]): Ignorable[] {
    const target = app.current?.rules && keyOf(vscode.Uri.file(app.current.rules.file));
    if (vscode.workspace.textDocuments.some(({ isDirty, uri }) => isDirty && keyOf(uri) === target)) {
      throw new Error('The ignore rules have unsaved changes. Save them first.');
    }
    return itemsOf(rows);
  }

  async function ignore(rows: readonly Node[]): Promise<void> {
    const session = app.current;
    const items = toIgnore(rows);
    if (!session?.rules || items.length === 0) return;
    if (rows.some((row) => app.provider.blocksOf(row).some((block) => app.editors.isWriting(block)))) throw new Error(UNFINISHED);
    const { rules } = session;
    const before = await rules.read();
    await rules.ignore(items);
    const after = await rules.read();
    await session.refresh();
    const covers = (file: string) => items.some((item) => file === item.path || (item.folder && file.startsWith(`${item.path}/`)));
    const kept = session.snapshot.files.filter((file) => covers(file.path) && session.isKeptForComments(file.path)).length;
    const note = kept === 0 ? ''
      : ` ${kept === 1 ? 'A file with comments stays' : `${kept} files with comments stay`} in the list until the comments are closed.`;
    const answer = await vscode.window.showInformationMessage(`Ignoring ${nameOf(rows)}.${note}`, 'Undo');
    if (answer !== 'Undo') return;
    // Rules written in the meantime are not ours to undo.
    if ((await rules.read()) !== after) await editRules();
    else {
      await rules.write(before);
      await session.refresh();
    }
  }

  async function stopIgnoring(rows: readonly Node[]): Promise<void> {
    const items = toIgnore(rows);
    if (!app.current?.rules || items.length === 0) return;
    const line = await app.current.rules.stop(items);
    await app.current.refresh();
    if (line === null) return;
    await editRules(line);
    void vscode.window.showInformationMessage('This rule covers more than what you chose. Change or delete it, then save.');
  }

  /** Opens the rules as text, at a line counted from 1. */
  async function editRules(line?: number): Promise<void> {
    if (!app.current?.rules) return;
    await app.current.rules.prepare();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(app.current.rules.file));
    const at = line === undefined ? undefined : document.lineAt(Math.min(line, document.lineCount) - 1).range;
    await vscode.window.showTextDocument(document, { preview: false, ...(at && { selection: at }) });
  }

  async function addRowsToCategory(rows: readonly Node[]): Promise<void> {
    const session = app.current;
    const items = itemsOf(rows);
    if (!session || items.length === 0) return;
    if (vscode.workspace.textDocuments.some(({ isDirty, uri }) => isDirty && isCategoryFile(uri))) {
      throw new Error('The rules of a category have unsaved changes. Save them first.');
    }
    const added = await addToCategory(session, app.categories, items, nameCategory);
    if (!added) return;
    await session.sortAgain();
    const { category, before, after, rules } = added;
    const edit = 'Edit Rules';
    const undo = 'Undo';
    const what = rules.length === 1 ? rules[0] : `${rules.length} rules`;
    const answer = await vscode.window.showInformationMessage(`Added to ${category.name}: ${what}`, undo, edit);
    // Rules written in the meantime are not ours to undo.
    if (answer === edit || (answer === undo && (await app.categories.rules(category.id)) !== after)) app.categoriesPage.open(category.id);
    else if (answer === undo) {
      await app.categories.write(category.id, before);
      await session.sortAgain();
    }
  }

  async function nameCategory(): Promise<Category | null> {
    const taken = [...await app.categories.list(), OTHER].map(({ name }) => name.toLowerCase());
    const name = await vscode.window.showInputBox({
      title: 'New Category',
      prompt: 'Name of the category',
      validateInput: (text) => (taken.includes(text.trim().toLowerCase()) ? 'There is a category with this name.' : text.trim() === '' ? '' : null),
    });
    return name?.trim() ? app.categories.create(name) : null;
  }

  function isCategoryFile(uri: vscode.Uri): boolean {
    const folder = keyOf(vscode.Uri.file(app.categories.folder)) + path.sep;
    const file = keyOf(uri);
    return file.startsWith(folder) && file.endsWith(CATEGORY_FILE);
  }

  return {
    rowsOf, blocksOf, nameOf, ignore, stopIgnoring, editRules, addRowsToCategory, isCategoryFile,
  };
}

export type RowActions = ReturnType<typeof rowActions>;
