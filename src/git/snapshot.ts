import { isUtf8 } from 'node:buffer';
import { copyFile, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { arrangeFiles, buildFile, isRewritten, type FileOnDisk } from '../core/diff/blocks.ts';
import { inTurns } from '../core/util/limit.ts';
import { isNotebook } from '../core/formats/notebook.ts';
import { parseDiff, type RawFile } from '../core/diff/parseDiff.ts';
import type { Snapshot } from '../core/types.ts';
import { git, GitError, gitText } from './git.ts';
import type { Repository } from './history.ts';

/** From this size on Git only tells that a file changed; the lines of a huge log would fill the memory. */
const LARGE = 20_000_000;

// Set explicitly, so the user's own diff settings cannot change the result.
const DIFF = [
  '-c', `core.bigFileThreshold=${LARGE}`,
  '-c', 'core.quotePath=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false',
  'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--full-index',
  '--unified=3', '--inter-hunk-context=0', '--diff-algorithm=histogram', '--indent-heuristic',
  '--find-renames', '--ignore-submodules=none', '--submodule=short', '-O/dev/null',
  '--src-prefix=a/', '--dst-prefix=b/',
];

const MAX_TEXT = 5_000_000;
/** Files read at the same time: a system lets a program open only so many. */
const AT_ONCE = 24;
/** Files that other programs keep for themselves; with more than these, something else is wrong. */
const MAX_UNREADABLE = 20;

async function readDisk(root: string, file: RawFile): Promise<FileOnDisk> {
  const missing = { text: null, editable: false };
  if (file.deleted || file.unreadable) return missing;
  try {
    const target = path.join(root, file.newPath);
    const info = await lstat(target);
    if (file.binary) return { ...missing, isLarge: info.isFile() && info.size >= LARGE };
    if (!info.isFile() || info.size > MAX_TEXT) return missing;
    const content = await readFile(target);
    return { text: content.toString('utf8'), editable: isUtf8(content) };
  } catch {
    // Gone since the diff was made; the next refresh will see it.
    return missing;
  }
}

/** Cells and functions may start before the lines that Git shows, so there the old version is needed whole. */
async function readOldVersion(root: string, file: RawFile, text: string | null): Promise<string | null> {
  const { oldPath, oldBlob, added, deleted, binary, hunks } = file;
  if (!(isNotebook(oldPath) || isRewritten(file, text)) || added || deleted || binary || hunks.length === 0) return null;
  try {
    const size = Number(await gitText(root, ['cat-file', '-s', oldBlob]));
    return size > MAX_TEXT ? null : (await git(root, ['cat-file', 'blob', oldBlob])).toString('latin1');
  } catch {
    return null;
  }
}

/** Puts untracked files in the index, without their content. */
export async function register(root: string, names: readonly string[], env: Record<string, string>): Promise<void> {
  const add = (input: readonly string[]) => git(
    root,
    [
      '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', 'add', '--intent-to-add',
      '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul',
    ],
    { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, input: input.join('\0') },
  );
  try {
    await add(names);
  } catch (error) {
    // One file deleted since they were listed makes Git refuse all of them.
    const found = await inTurns(names, AT_ONCE, (name) => lstat(path.join(root, name)).then(() => true, () => false));
    const left = names.filter((_, index) => found[index]);
    if (left.length === names.length) throw error;
    if (left.length > 0) await add(left);
  }
}

/** The differences, and the files that Git could not open: one of them must not hide all the others. */
async function compare(
  root: string, base: string, untracked: ReadonlySet<string>, env: Record<string, string>,
): Promise<RawFile[]> {
  const unreadable: RawFile[] = [];
  for (;;) {
    try {
      const output = await git(root, [...DIFF, base, '--'], { env });
      return [...parseDiff(output.toString('latin1')), ...unreadable];
    } catch (error) {
      const name = error instanceof GitError && /^fatal: cannot hash (.+)$/m.exec(error.message)?.[1];
      if (!name || unreadable.length >= MAX_UNREADABLE || unreadable.some(({ newPath }) => newPath === name)) throw error;
      const added = untracked.has(name);
      unreadable.push({
        oldPath: name, newPath: name, added, deleted: false, renamed: false, binary: false, unreadable: true,
        oldMode: '', newMode: '', oldBlob: '', newBlob: '', hunks: [],
      });
      // From here on Git leaves it alone, in the temporary index only.
      await git(root, ['update-index', added ? '--force-remove' : '--assume-unchanged', '--', name], { env });
    }
  }
}

/**
 * Compares a commit or tree with the files on disk, untracked ones included.
 * Untracked files are registered in a temporary copy of the index, so Git treats
 * them like all others while the user's own index stays as it is.
 */
export async function readSnapshot(repository: Repository, base: string): Promise<Snapshot> {
  const { root, gitDir } = repository;
  const temp = await mkdtemp(path.join(tmpdir(), 'racoon-'));
  try {
    const index = path.join(temp, 'index');
    await copyFile(path.join(gitDir, 'index'), index).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const env = { GIT_INDEX_FILE: index };

    const untracked = (
      await git(root, ['ls-files', '--others', '--exclude-standard', '-z'], { env })
    )
      .toString('utf8')
      .split('\0')
      // Names ending in a slash are repositories nested in this one.
      .filter((name) => name !== '' && !name.endsWith('/'));
    if (untracked.length > 0) await register(root, untracked, env);

    const files = await inTurns(await compare(root, base, new Set(untracked), env), AT_ONCE, async (file) => {
      const disk = await readDisk(root, file);
      const old = await readOldVersion(root, file, disk.text);
      return buildFile(file, disk, old);
    });
    return { base, files: arrangeFiles(files) };
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

/** The old version of a file with the bytes a checkout would write; null when it was not a regular file. */
export async function readOldFile(
  root: string, base: string, name: string,
): Promise<{ content: Buffer; mode: number } | null> {
  const entry = await gitText(root, ['--literal-pathspecs', 'ls-tree', '--full-tree', base, '--', name]);
  const mode = /^100(644|755) blob /.exec(entry)?.[1];
  if (!mode) return null;
  return { content: await git(root, ['cat-file', '--filters', `${base}:${name}`]), mode: parseInt(mode, 8) };
}

/** The old version of a file, for syntax colors. */
export async function readBlob(root: string, blob: string): Promise<string | null> {
  if (!blob || /^0+$/.test(blob)) return null;
  try {
    return await gitText(root, ['cat-file', 'blob', blob]);
  } catch {
    return null;
  }
}
