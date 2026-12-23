import * as vscode from 'vscode';
import { CHANGES_VIEW_ID, ChangesProvider } from './changesView.ts';

export interface RacoonApi {
  readonly changesView: vscode.TreeView<vscode.TreeItem>;
}

export function activate(context: vscode.ExtensionContext): RacoonApi {
  const changesView = vscode.window.createTreeView(CHANGES_VIEW_ID, {
    treeDataProvider: new ChangesProvider(),
  });
  context.subscriptions.push(changesView);
  return { changesView };
}
