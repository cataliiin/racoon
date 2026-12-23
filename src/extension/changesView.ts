import * as vscode from 'vscode';

export const CHANGES_VIEW_ID = 'racoon.changes';

/** Lists changed files and their blocks. Empty until the diff engine exists. */
export class ChangesProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): vscode.TreeItem[] {
    return [];
  }
}
