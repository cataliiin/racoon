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
const TITLE = 'Choose What to Review';

function commitsText(count: number): string {
  return count === 1 ? 'last commit' : `last ${count} commits`;
}

function sizeOf({ files, added, removed }: Commit): string {
  if (files === 0) return 'no file changes';
  return [`${files} ${files === 1 ? 'file' : 'files'}`, added > 0 && `+${added}`, removed > 0 && `−${removed}`].filter(Boolean).join(' ');
}

/** Commit subjects are plain text, but labels turn `$(name)` into an icon. */
function plain(text: string): string {
  return text.replaceAll('$(', '$\u200b(');
}

/** Every row reads the same way: its name, and below it only facts about what the name stands for. */
function rows(
  commits: readonly Commit[], emptyTree: string, selected: string | null, currentLabel: string, unpushed: { base: string; count: number } | null,
): ScopeItem[] {
  const now = new Date();
  // Two rows can start at the same place. Both are checked, as both give the review in use.
  const mark = (base: string | null, icon: string) => `$(${base === selected ? 'check' : icon})`;
  const items: ScopeItem[] = [{
    label: `${mark(null, 'edit')} Uncommitted changes`,
    detail: 'Only what is not in a commit yet, new files included',
    base: null,
    summary: 'uncommitted changes only',
  }];
  if (unpushed) {
    items.push({
      label: `${mark(unpushed.base, 'cloud-upload')} Everything not pushed yet`,
      detail: `The ${commitsText(unpushed.count)} and uncommitted changes`,
      base: unpushed.base,
      summary: `${commitsText(unpushed.count)} + uncommitted changes`,
    });
  }
  const known = selected === null || selected === unpushed?.base || commits.some((commit) => (commit.parent ?? emptyTree) === selected);
  if (!known) {
    // Too old for the list, or on another branch.
    items.push({ label: `$(check) ${currentLabel}`, detail: 'What you are reviewing now', base: selected });
  }
  let day = '';
  commits.forEach((commit, index) => {
    const date = new Date(commit.date);
    const heading = dayOf(date, now);
    if (heading !== day) {
      items.push({ label: index === 0 ? `From a commit to now · ${heading}` : heading, kind: vscode.QuickPickItemKind.Separator });
    }
    day = heading;
    const base = commit.parent ?? emptyTree;
    items.push({
      label: `${mark(base, 'git-commit')} ${plain(commit.subject) || '(no message)'}`,
      detail: [ago(date, now), plain(commit.author), sizeOf(commit), commit.hash.slice(0, 7)].join(' · '),
      base,
      summary: `${commitsText(index + 1)} + uncommitted changes`,
    });
  });
  return items;
}

/** Asks where the review should start from. */
export async function pickScope(session: ReviewSession, choose: (scope: Scope) => Promise<void>): Promise<void> {
  const { root, emptyTree } = session.repository;
  const { scope } = session;
  const pick = vscode.window.createQuickPick<ScopeItem>();
  pick.title = TITLE;
  pick.placeholder = 'Pick a commit to review it and everything newer, or type to search';
  pick.matchOnDetail = true;
  pick.busy = true;
  const chosen = new Promise<ScopeItem | undefined>((resolve) => {
    pick.onDidAccept(() => {
      const [item] = pick.selectedItems;
      if (item) resolve(item);
    });
    pick.onDidHide(() => resolve(undefined));
  });
  pick.onDidChangeActive(([item]) => (pick.title = item?.summary ? `Review: ${item.summary}` : TITLE));
  pick.show();
  try {
    const head = await headCommit(root);
    const [commits, pushed] = head ? await Promise.all([recentCommits(root, LIMIT), unpushedBase(root)]) : [[], null];
    const count = pushed ? await countCommits(root, pushed) : 0;
    // Starting after the newest commit leaves only what is not committed.
    const selected = scope.kind === 'since' && scope.base !== head ? scope.base : null;
    pick.items = rows(commits, emptyTree, selected, session.scopeLabel, pushed && count > 0 ? { base: pushed, count } : null);
    pick.activeItems = pick.items.filter((item) => item.base === selected).slice(0, 1);
    pick.busy = false;
    const choice = await chosen;
    if (choice?.base === undefined) return;
    pick.hide();
    await choose(choice.base === null ? { kind: 'uncommitted' } : { kind: 'since', base: choice.base });
  } finally {
    pick.dispose();
  }
}
