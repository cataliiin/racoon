import path from 'node:path';
import * as vscode from 'vscode';
import { pathKey } from '../core/util/pathKey.ts';
import type { ReviewSession } from '../session/session.ts';

const REFRESH_DELAY = 300;

/** To tell whether two addresses are of the same file. */
export function keyOf(uri: vscode.Uri): string {
  return pathKey(uri.fsPath, process.platform);
}

/** Refreshes the list when files or commits change. */
export function watch(session: ReviewSession): vscode.Disposable[] {
  let timer: NodeJS.Timeout | undefined;
  const refresh = () => {
    // Not restarted by later events: a long build would postpone it forever.
    timer ??= setTimeout(() => {
      timer = undefined;
      void session.refresh();
    }, REFRESH_DELAY);
  };
  const { root, gitDir } = session.repository;
  const inGitDir = keyOf(vscode.Uri.file(path.join(root, '.git'))) + path.sep;
  const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
  const commits = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(gitDir), '{HEAD,logs/HEAD}'),
  );
  const onFile = (uri: vscode.Uri) => {
    if (!keyOf(uri).startsWith(inGitDir)) refresh();
  };
  return [
    files, commits,
    files.onDidChange(onFile), files.onDidCreate(onFile), files.onDidDelete(onFile),
    commits.onDidChange(refresh), commits.onDidCreate(refresh),
    vscode.window.onDidChangeWindowState((state) => state.focused && refresh()),
    { dispose: () => clearTimeout(timer) },
  ];
}
