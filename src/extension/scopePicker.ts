import * as vscode from 'vscode';
import { headCommit, recentCommits } from '../git/history.ts';
import type { ReviewSession } from '../session/session.ts';

const age = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

interface ScopeItem extends vscode.QuickPickItem {
  base?: string | null;
}

/** Asks where the review should start from. */
export async function pickScope(session: ReviewSession): Promise<void> {
  const { root, emptyTree } = session.repository;
  const commits = (await headCommit(root)) ? await recentCommits(root, 100) : [];
  const { scope } = session;
  const items: ScopeItem[] = [
    {
      label: 'Uncommitted changes',
      detail: 'Everything not in a commit yet, new files included',
      picked: scope.kind === 'uncommitted',
    },
    { label: 'Latest commits, plus uncommitted changes', kind: vscode.QuickPickItemKind.Separator },
    ...commits.map((commit, index): ScopeItem => ({
      label: index === 0 ? 'Last commit' : `Last ${index + 1} commits`,
      description: `from “${commit.subject}”`,
      detail: `${commit.hash.slice(0, 7)} · ${age.format(new Date(commit.date))}`,
      base: commit.parent ?? emptyTree,
    })),
  ];
  const choice = await vscode.window.showQuickPick(items, {
    title: 'Review from',
    placeHolder: 'Choose the first commit you want to review',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!choice) return;
  await session.setScope(choice.base ? { kind: 'since', base: choice.base } : { kind: 'uncommitted' });
}
