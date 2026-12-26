import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export class GitError extends Error {
  readonly exitCode: number | null;

  constructor(message: string, exitCode: number | null) {
    super(message);
    this.name = 'GitError';
    this.exitCode = exitCode;
  }
}

interface GitOptions {
  input?: string;
  env?: Record<string, string>;
}

let found: string | null = null;

/**
 * Windows looks for a program first in the folder it starts in, which is the project here: a `git.exe`
 * in there would run instead of Git. So Git is looked for only where the system keeps its programs.
 */
function program(): string {
  if (process.platform !== 'win32') return 'git';
  if (found !== null && existsSync(found)) return found;
  found = (process.env['PATH'] ?? '').split(path.delimiter)
    .map((folder) => folder.trim().replace(/^"(.*)"$/, '$1'))
    .filter((folder) => path.isAbsolute(folder))
    .map((folder) => path.join(folder, 'git.exe'))
    .find((file) => existsSync(file)) ?? null;
  if (found === null) throw new GitError('Git could not start: there is no git.exe in the folders of PATH.', null);
  return found;
}

/** Runs Git without a shell and without touching the user's index or locks. */
export function git(cwd: string, args: readonly string[], options: GitOptions = {}): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Inherited values could point to another repository.
  for (const key of [
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) delete env[key];
  Object.assign(env, { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, options.env);

  return new Promise((resolve, reject) => {
    const child = spawn(program(), args, { cwd, env, windowsHide: true });
    const output: Buffer[] = [];
    const problems: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => problems.push(chunk));
    child.on('error', (error) => reject(new GitError(`Git could not start: ${error.message}`, null)));
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new GitError(Buffer.concat(problems).toString('utf8').trim() || `git ${args[0]} failed (code ${code})`, code));
    });
    // Git may exit before reading its input; the exit code tells the story.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
}

export async function gitText(cwd: string, args: readonly string[], options?: GitOptions): Promise<string> {
  return (await git(cwd, args, options)).toString('utf8').replace(/\r?\n$/, '');
}
