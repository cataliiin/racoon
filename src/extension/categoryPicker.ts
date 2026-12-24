import path from 'node:path';
import * as vscode from 'vscode';
import type { Categories, Category } from '../session/categories.ts';
import { type Ignorable, ruleFor } from '../session/ignoreRules.ts';
import type { ReviewSession } from '../session/session.ts';
import { listedPaths } from '../session/viewModel.ts';

const EDIT: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('settings-gear'), tooltip: 'Edit Categories' };
const CLEAR: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('clear-all'), tooltip: 'Show All Files' };

type Row = vscode.QuickPickItem & { readonly id: string };

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`;
}

/** Names are plain text, but labels turn `$(name)` into an icon. */
const plain = (text: string) => text.replaceAll('$(', '$\u200b(');

function rowOf(session: ReviewSession, { id, name }: Category): Row {
  const files = listedPaths(session).filter((file) => session.categoriesOf(file).has(id));
  const { done, total } = session.progress(files.flatMap((file) => session.findFile(file)?.blocks ?? []));
  return {
    id,
    label: plain(name),
    description: files.length === 0 ? 'no files now'
      : `${plural(files.length, 'file')} · ${total > done ? `${plural(total - done, 'block')} left` : 'all Ok'}`,
  };
}

/** Several categories can be ticked at once. The list behind follows every tick. */
export function pickFilter(session: ReviewSession, edit: (id?: string) => void): void {
  const pick = vscode.window.createQuickPick<Row>();
  pick.canSelectMany = true;
  pick.title = 'Show Only These Files';
  pick.placeholder = 'Nothing ticked shows all files';
  pick.items = session.categories
    .filter(({ id }) => session.filter.has(id) || listedPaths(session).some((file) => session.categoriesOf(file).has(id)))
    .map((category) => rowOf(session, category));
  pick.selectedItems = pick.items.filter(({ id }) => session.filter.has(id));
  pick.buttons = [CLEAR, EDIT];
  pick.onDidChangeSelection((rows) => {
    const ids = rows.map(({ id }) => id);
    if (ids.length !== session.filter.size || ids.some((id) => !session.filter.has(id))) session.setFilter(ids);
  });
  pick.onDidTriggerButton((button) => {
    if (button === CLEAR) session.setFilter([]);
    pick.hide();
    if (button === EDIT) edit();
  });
  pick.onDidAccept(() => pick.hide());
  pick.onDidHide(() => pick.dispose());
  pick.show();
}

/** Asks for a category and writes the rules for some rows of the list into it. */
export async function addToCategory(
  session: ReviewSession, categories: Categories, items: readonly Ignorable[], create: () => Promise<Category | null>,
): Promise<{ category: Category; before: string; after: string; rules: readonly string[] } | null> {
  const isIn = (id: string) => items.every((item) => !item.folder && session.categoriesOf(item.path).has(id));
  const known = await categories.list();
  const name = items.length === 1 ? path.posix.basename(items[0]!.path) : 'the selection';
  const chosen = await vscode.window.showQuickPick([
    ...known.map((category) => ({ label: plain(category.name), description: isIn(category.id) ? 'already in' : '', category })),
    { label: '', kind: vscode.QuickPickItemKind.Separator, category: null },
    { label: '$(add) New Category…', description: '', category: null },
  ], { title: `Add ${name} to a Category`, placeHolder: 'Choose a category' });
  if (!chosen) return null;

  const exact = items.map(ruleFor);
  // Categories are the same in all projects, so a kind of file is often what is meant.
  const endings = [...new Set(items.map((item) => (item.folder ? '' : path.posix.extname(item.path))))];
  const kinds = endings.every(Boolean) ? endings.map((ending) => `*${ending.replace(/[\\*?[]/g, '\\$&')}`) : [];
  let rules: readonly string[] = exact;
  if (kinds.length > 0) {
    const which = await vscode.window.showQuickPick([
      { label: `All ${endings.join(' and ')} files`, description: kinds.join('  '), rules: kinds },
      { label: items.length === 1 ? 'Only this file' : 'Only these files', description: exact.length === 1 ? exact[0]! : '', rules: exact },
    ], { title: `Add to ${chosen.category?.name ?? 'a New Category'}`, placeHolder: 'What the category should catch' });
    if (!which) return null;
    ({ rules } = which);
  }
  const category = chosen.category ?? await create();
  if (!category) return null;
  const before = await categories.rules(category.id);
  await categories.add(category.id, rules);
  return { category, before, after: await categories.rules(category.id), rules };
}
