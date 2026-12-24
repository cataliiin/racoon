import { isUtf8 } from 'node:buffer';
import { copyFile, lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { arrangeFiles, buildFile, isRewritten, type FileOnDisk } from '../core/blocks.ts';
import { isNotebook } from '../core/notebook.ts';
import { parseDiff, type RawFile } from '../core/parseDiff.ts';
import type { Snapshot } from '../core/types.ts';
import { git, gitText } from './git.ts';
import type { Repository } from './history.ts';

// Set explicitly, so the user's own diff settings cannot change the result.
const DIFF = [
  '-c', 'core.quotePath=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false',
  'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--full-index',
  '--unified=3', '--inter-hunk-context=0', '--diff-algorithm=histogram', '--indent-heuristic',
  '--find-renames', '--ignore-submodules=none', '--submodule=short', '-O/dev/null',
  '--src-prefix=a/', '--dst-prefix=b/',
];

const MAX_TEXT = 5_000_000;

async function readDisk(root: string, file: RawFile): Promise<FileOnDisk> {
  const missing = { text: null, editable: false };
  if (file.deleted || file.binary) return missing;
  try {
    const target = path.join(root, file.newPath);
    const info = await lstat(target);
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
    if (untracked.length > 0) {
      await git(
        root,
        [
          '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', 'add', '--intent-to-add',
          '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul',
        ],
        { env: { ...env, GIT_LITERAL_PATHSPECS: '1' }, input: untracked.join('\0') },
      );
    }

    const output = await git(root, [...DIFF, base, '--'], { env });
    const raw = parseDiff(output.toString('latin1'));
    const files = await Promise.all(
      raw.map(async (file) => {
        const disk = await readDisk(root, file);
        const old = await readOldVersion(root, file, disk.text);
        return buildFile(file, disk, old);
      }),
    );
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
