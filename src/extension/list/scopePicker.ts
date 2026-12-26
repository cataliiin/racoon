import * as vscode from 'vscode';
import { ago, dayOf } from '../../core/util/time.ts';
import { type Commit, countCommits, headCommit, recentCommits, unpushedBase } from '../../git/history.ts';
import type { ReviewSession } from '../../session/session.ts';
import type { Scope } from '../../session/store.ts';

interface ScopeItem extends vscode.QuickPickItem {
  /** Null stands for uncommitted changes only. */
  base?: string | null;
  /** What gets reviewed, shown on top while the row is highlighted. */
  summary?: string;
}

const LIMIT = 100;

function commitsText(count: number): string {
  return count === 1 ? 'the last commit' : `the last ${count} commits`;
}

function sizeOf({ files, added, removed }: Commit): string {
  if (files === 0) return 'no file changes';
  return [`${files} ${files === 1 ? 'file' : 'files'}`, added > 0 && `+${added}`, removed > 0 && `−${removed}`].filter(Boolean).join(' ');
}

/** Commit subjects are plain text, but labels turn `$(name)` into an icon. */
function plain(text: string): string {
  return text.replaceAll('$(', '$\u200b(');
}

function rows(commits: readonly Commit[], emptyTree: string, selected: string | null, unpushed: { base: string; count: number } | null): ScopeItem[] {
  const now = new Date();
  // The start in use is checked once, on the row that names it best.
  const known = commits.some((commit) => (commit.parent ?? emptyTree) === selected);
  const mark = (base: string | null, icon: string) => `$(${base === selected ? 'check' : icon})`;
  const items: ScopeItem[] = [{
    label: `${mark(null, 'edit')} Uncommitted changes only`,
    description: 'what is not in a commit yet, new files included',
    base: null,
    summary: 'Review uncommitted changes only',
  }];
  if (unpushed) {
    items.push({
      label: `${known ? '$(cloud-upload)' : mark(unpushed.base, 'cloud-upload')} Everything not pushed yet`,
      description: `${unpushed.count} ${unpushed.count === 1 ? 'commit' : 'commits'} and uncommitted changes`,
      base: unpushed.base,
      summary: `Review ${commitsText(unpushed.count)} and uncommitted changes`,
    });
  }
  let day = '';
  commits.forEach((commit, index) => {
    const date = new Date(commit.date);
    const heading = dayOf(date, now);
    if (heading !== day) items.push({ label: heading, kind: vscode.QuickPickItemKind.Separator });
    day = heading;
    const base = commit.parent ?? emptyTree;
    items.push({
      label: `${mark(base, 'git-commit')} ${plain(commit.subject) || '(no message)'}`,
      description: `${ago(date, now)} · ${plain(commit.author)}`,
      detail: `${index === 0 ? 'Last commit' : `Last ${index + 1} commits`} · this one: ${sizeOf(commit)} · ${commit.hash.slice(0, 7)}`,
      base,
      summary: `Review ${commitsText(index + 1)} and uncommitted changes`,
    });
  });
  return items;
}

/** Asks where the review should start from. */
export async function pickScope(session: ReviewSession, choose: (scope: Scope) => Promise<void>): Promise<void> {
  const { root, emptyTree } = session.repository;
  const { scope } = session;
  const selected = scope.kind === 'since' ? scope.base : null;
  const pick = vscode.window.createQuickPick<ScopeItem>();
  pick.title = 'Review from';
  pick.placeholder = 'Choose the first commit to review; everything after it is included. Type to search.';
  pick.matchOnDescription = true;
  pick.matchOnDetail = true;
  pick.busy = true;
  const chosen = new Promise<ScopeItem | undefined>((resolve) => {
    pick.onDidAccept(() => {
      const [item] = pick.selectedItems;
      if (item) resolve(item);
    });
    pick.onDidHide(() => resolve(undefined));
  });
  pick.onDidChangeActive(([item]) => (pick.title = item?.summary ?? 'Review from'));
  pick.show();
  try {
    const head = await headCommit(root);
    const [commits, pushed] = head ? await Promise.all([recentCommits(root, LIMIT), unpushedBase(root)]) : [[], null];
    const count = pushed ? await countCommits(root, pushed) : 0;
    pick.items = rows(commits, emptyTree, selected, pushed && count > 0 ? { base: pushed, count } : null);
    const current = pick.items.filter((item) => item.base === selected);
    // The commit itself, rather than the shortcut that starts at the same place.
    pick.activeItems = current.slice(-1);
    pick.busy = false;
    const choice = await chosen;
    if (choice?.base === undefined) return;
    pick.hide();
    await choose(choice.base === null ? { kind: 'uncommitted' } : { kind: 'since', base: choice.base });
  } finally {
    pick.dispose();
  }
}
