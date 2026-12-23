import path from 'node:path';
import { git, GitError, gitText } from './git.ts';

export interface Repository {
  root: string;
  gitDir: string;
  /** Stands for "nothing", the state before the first commit. */
  emptyTree: string;
}

export interface Commit {
  hash: string;
  parent: string | null;
  subject: string;
  /** ISO 8601. */
  date: string;
}

/** Null when the folder is not inside a Git working tree. */
export async function findRepository(folder: string): Promise<Repository | null> {
  try {
    const root = path.normalize(await gitText(folder, ['rev-parse', '--show-toplevel']));
    const gitDir = path.normalize(await gitText(folder, ['rev-parse', '--absolute-git-dir']));
    const emptyTree = await gitText(root, ['hash-object', '-t', 'tree', '--stdin']);
    return { root, gitDir, emptyTree };
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 128) return null;
    throw error;
  }
}

async function succeeds(root: string, args: readonly string[]): Promise<boolean> {
  try {
    await git(root, args);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.exitCode !== null) return false;
    throw error;
  }
}

/** The current commit, or null in a repository without commits. */
export async function headCommit(root: string): Promise<string | null> {
  if (!(await succeeds(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']))) return null;
  return gitText(root, ['rev-parse', 'HEAD']);
}

export function objectExists(root: string, hash: string): Promise<boolean> {
  return succeeds(root, ['cat-file', '-e', hash]);
}

export function isAncestor(root: string, ancestor: string, commit: string): Promise<boolean> {
  return succeeds(root, ['merge-base', '--is-ancestor', ancestor, commit]);
}

/** Commits after `base`; all of them when `base` is null. */
export async function countCommits(root: string, base: string | null): Promise<number> {
  const range = base ? `${base}..HEAD` : 'HEAD';
  return Number(await gitText(root, ['rev-list', '--count', '--first-parent', range]));
}

export async function recentCommits(root: string, limit: number): Promise<Commit[]> {
  const output = await gitText(root, [
    'log', '--first-parent', '-z', `--max-count=${limit}`, '--format=%H%x1f%P%x1f%s%x1f%cI',
  ]);
  return output.split('\0').filter(Boolean).map((record) => {
    const [hash = '', parents = '', subject = '', date = ''] = record.split('\x1f');
    return { hash, parent: parents.split(' ')[0] || null, subject, date };
  });
}
