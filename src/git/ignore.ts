import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, GitError } from './git.ts';

const hasRules = (text: string) => text.split('\n').some((line) => /^\s*[^#\s]/.test(line));

/**
 * Finds the paths covered by rules written like in `.gitignore`, with the number of the
 * line that decides about each one. Git itself matches them, in an empty repository:
 * the project's own ignore files have no say, and deleted files are matched as well.
 */
export async function matchIgnored(rules: string, paths: readonly string[]): Promise<Map<string, number>> {
  return (await matchEach([rules], paths))[0]!;
}

/** Like `matchIgnored`, for several sets of rules that know nothing about each other. */
export async function matchEach(
  sets: readonly string[], paths: readonly string[], { anyCase = false } = {},
): Promise<Map<string, number>[]> {
  if (paths.length === 0 || !sets.some(hasRules)) return sets.map(() => new Map());
  const temp = await mkdtemp(path.join(tmpdir(), 'racoon-ignore-'));
  try {
    await git(temp, ['init', '-q', '--template=']);
    // The `./` keeps names that start with a colon from being read as something else.
    const input = paths.map((name) => `./${name}`).join('\0');
    return await Promise.all(sets.map(async (rules, index) => {
      const matched = new Map<string, number>();
      if (!hasRules(rules)) return matched;
      const file = path.join(temp, `rules-${index}`);
      await writeFile(file, rules);
      const output = await git(
        temp,
        ['-c', `core.excludesFile=${file.replaceAll('\\', '/')}`, ...(anyCase ? ['-c', 'core.ignoreCase=true'] : []),
          'check-ignore', '--no-index', '--verbose', '-z', '--stdin'],
        { input },
      ).catch((error: unknown) => {
        // The code for "none of them".
        if (error instanceof GitError && error.exitCode === 1) return Buffer.alloc(0);
        throw error;
      });
      const fields = output.toString('utf8').split('\0');
      for (let i = 0; i + 3 < fields.length; i += 4) {
        const [, line, pattern, name] = fields.slice(i, i + 4);
        // An exception is reported too, as the rule that decided.
        if (!pattern!.startsWith('!')) matched.set(name!.slice(2), Number(line));
      }
      return matched;
    }));
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
