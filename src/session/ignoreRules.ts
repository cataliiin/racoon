import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { matchIgnored } from '../git/ignore.ts';

const FIRST_LINES = `# What matches these rules moves to "Ignored" and does not need a review.
# They are written like in .gitignore, are only yours and stay outside the project.
`;
const EXAMPLES = `# For example:
#   dist/
#   *.g.dart
#   !important.g.dart

`;
const INTRO = `${FIRST_LINES}#
# What .gitignore already leaves out never shows up in Racoon, so it does not have to
# be repeated here. Files that are in Git anyway do show up, even if .gitignore names them.
#
${EXAMPLES}`;
/** How the file began in earlier versions. */
const OLD_INTRO = FIRST_LINES + EXAMPLES;

/** A row of the list: a file, or a folder with everything in it. */
export interface Ignorable {
  readonly path: string;
  readonly folder: boolean;
}

/** The rule for exactly this file or folder. */
export function ruleFor({ path: name, folder }: Ignorable): string {
  const escaped = name.replace(/[\\*?[]/g, '\\$&').replace(/ $/, '\\ ');
  return `/${escaped}${folder ? '/' : ''}`;
}

const linesOf = (text: string) => text.split(/\r?\n/);

function append(text: string, rules: readonly string[]): string {
  if (rules.length === 0) return text;
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${rules.join('\n')}\n`;
}

/** The user's rules for one project, in a text file they can also edit by hand. */
export class IgnoreRules {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  async read(): Promise<string> {
    try {
      return await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  async write(text: string): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, text, 'utf8');
  }

  /** Makes sure there is a file to open, with the explanations of this version. */
  async prepare(): Promise<void> {
    const text = await this.read();
    if (text === '') await this.write(INTRO);
    else if (text.startsWith(OLD_INTRO)) await this.write(INTRO + text.slice(OLD_INTRO.length));
  }

  async ignore(items: readonly Ignorable[]): Promise<void> {
    const text = (await this.read()) || INTRO;
    const known = linesOf(text);
    // Later rules win, so an exception made before has to go first.
    const exceptions = new Set(items.map((item) => `!${ruleFor(item)}`));
    const kept = known.some((line) => exceptions.has(line))
      ? known.filter((line) => !exceptions.has(line)).join('\n') : text;
    await this.write(append(kept, items.map(ruleFor).filter((rule) => !known.includes(rule))));
  }

  /**
   * Takes files and folders out of the rules. What only a wider rule covers, such as
   * one for the folder around it, is left for the user: returns the number of its line.
   */
  async stop(items: readonly Ignorable[]): Promise<number | null> {
    const own = new Set(items.map(ruleFor));
    const before = await this.read();
    let text = linesOf(before).some((line) => own.has(line))
      ? linesOf(before).filter((line) => !own.has(line)).join('\n') : before;
    const files = items.filter((item) => !item.folder);
    // For a folder, any name inside tells whether a rule still covers it.
    const probes = items.map((item) => (item.folder ? `${item.path}/x` : item.path));
    const still = await matchIgnored(text, probes);
    text = append(text, files.filter((item) => still.has(item.path)).map((item) => `!${ruleFor(item)}`));
    const left = await matchIgnored(text, probes);
    // An exception inside an ignored folder has no effect in Git.
    const useless = new Set(files.filter((item) => left.has(item.path)).map((item) => `!${ruleFor(item)}`));
    if (useless.size > 0) text = linesOf(text).filter((line) => !useless.has(line)).join('\n');
    if (text !== before) await this.write(text);
    const line = [...(await matchIgnored(text, probes)).values()][0];
    return line ?? null;
  }
}
