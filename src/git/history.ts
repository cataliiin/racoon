import { access, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathKey } from '../core/util/pathKey.ts';
import { git, GitError, gitText } from './git.ts';

export interface Repository {
  /** Written the way the folder was opened, so that it fits the paths of the files opened from it. */
  root: string;
  /** The same place without symbolic links. The saved data is named after it. */
  realRoot: string;
  gitDir: string;
  /** Stands for "nothing", the state before the first commit. */
  emptyTree: string;
}

export interface Commit {
  hash: string;
  parent: string | null;
  subject: string;
  author: string;
  /** ISO 8601. */
  date: string;
  /** Size of the change, compared with the first parent. */
  files: number;
  added: number;
  removed: number;
}

/** Git resolves symbolic links; whoever opened the folder through one goes on using it. */
async function rootAsOpened(folder: string, realRoot: string): Promise<string> {
  const root = path.resolve(folder, await gitText(folder, ['rev-parse', '--show-cdup']));
  if (root === realRoot || (process.platform === 'win32' && pathKey(root, 'win32') === pathKey(realRoot, 'win32'))) return realRoot;
  // A link to a folder deep inside the repository has other folders above it.
  const [one, other] = await Promise.all([root, realRoot].map((place) => realpath(place).catch(() => null)));
  return one !== null && one === other ? root : realRoot;
}

/** Tells without running Git, which on a Mac without it would open an installer. */
export async function hasGitFolder(folder: string): Promise<boolean> {
  let place = await realpath(folder).catch(() => folder);
  for (;;) {
    if (await access(path.join(place, '.git')).then(() => true, () => false)) return true;
    const above = path.dirname(place);
    if (above === place) return false;
    place = above;
  }
}

/** The command Git suggests when it refuses a folder of another user; null for any other error. */
export function safeDirectoryCommand(error: unknown): string | null {
  if (!(error instanceof GitError) || !error.message.includes('dubious ownership')) return null;
  return /^\s*(git config --global --add safe\.directory .+?)\s*$/m.exec(error.message)?.[1] ?? null;
}

/** Null when the folder is not inside a Git working tree. */
export async function findRepository(folder: string): Promise<Repository | null> {
  try {
    const realRoot = path.normalize(await gitText(folder, ['rev-parse', '--show-toplevel']));
    const root = await rootAsOpened(folder, realRoot);
    const gitDir = path.normalize(await gitText(folder, ['rev-parse', '--absolute-git-dir']));
    const emptyTree = await gitText(root, ['hash-object', '-t', 'tree', '--stdin']);
    return { root, realRoot, gitDir, emptyTree };
  } catch (error) {
    // A folder of another user is a repository too; Git says how to allow it.
    if (error instanceof GitError && error.exitCode === 128 && !error.message.includes('dubious ownership')) return null;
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
    'log', '--first-parent', '-m', '--shortstat', '--no-ext-diff', '--no-show-signature', '--no-color',
    `--max-count=${limit}`, '--format=%x1e%H%x1f%P%x1f%s%x1f%an%x1f%cI%x1f',
  ]);
  return output.split('\x1e').slice(1).map((record) => {
    const [hash = '', parents = '', subject = '', author = '', date = '', stat = ''] = record.split('\x1f');
    const count = (pattern: RegExp) => Number(pattern.exec(stat)?.[1] ?? 0);
    return {
      hash, parent: parents.split(' ')[0] || null, subject, author, date,
      files: count(/(\d+) files? changed/), added: count(/(\d+) insertion/), removed: count(/(\d+) deletion/),
    };
  });
}

/** Where the commits that were not pushed yet start. Null without an upstream branch. */
export async function unpushedBase(root: string): Promise<string | null> {
  const upstream = '@{upstream}';
  if (!(await succeeds(root, ['rev-parse', '--verify', '--quiet', upstream]))) return null;
  if (!(await succeeds(root, ['merge-base', 'HEAD', upstream]))) return null;
  return gitText(root, ['merge-base', 'HEAD', upstream]);
}
