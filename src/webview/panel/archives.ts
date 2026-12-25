import { type ArchivedFile, type ArchiveChange, compareArchives } from '../../core/formats/archives.ts';
import { sizeText } from '../../core/formats/images.ts';
import { h } from '../common/dom.ts';

/** More lines than this would only make the page slow. */
const SHOWN = 1000;

const WORDS: Record<ArchiveChange['kind'], string> = { added: 'added', deleted: 'deleted', changed: 'changed', unknown: 'encrypted' };

export const filesText = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

function row(path: string, size: string, change?: ArchiveChange['kind']): HTMLElement {
  const name = path.lastIndexOf('/', path.length - 2) + 1;
  return h('li', { class: change ?? '' },
    h('span', { class: 'name' }, h('span', { class: 'quiet' }, path.slice(0, name)), path.slice(name)),
    change && h('span', { class: 'change' }, WORDS[change]),
    h('span', { class: 'quiet size' }, size));
}

function list(rows: readonly HTMLElement[], total: number): HTMLElement {
  return h('ul', { class: 'archived' }, ...rows, total > rows.length && h('li', { class: 'quiet' }, `and ${filesText(total - rows.length)} more`));
}

export function archiveListing(files: readonly ArchivedFile[]): HTMLElement {
  if (files.length === 0) return h('p', { class: 'quiet' }, 'This archive is empty.');
  return list(files.slice(0, SHOWN).map(({ path, size }) => row(path, path.endsWith('/') ? 'empty folder' : sizeText(size))), files.length);
}

function sizes({ kind, path, oldSize, newSize }: ArchiveChange): string {
  if (path.endsWith('/')) return 'empty folder';
  if (oldSize === null || newSize === null) return sizeText((oldSize ?? newSize)!);
  if (kind === 'unknown') return 'may have changed';
  if (oldSize === newSize) return `${sizeText(newSize)}, same size`;
  const [was, is] = [sizeText(oldSize), sizeText(newSize)];
  // Rounded, a small difference would not be seen.
  return was === is ? `${oldSize} → ${newSize} B` : `${was} → ${is}`;
}

/** The files that are not the same in the two versions. */
export function archiveChanges(before: readonly ArchivedFile[], after: readonly ArchivedFile[]): HTMLElement {
  const { changes, same } = compareArchives(before, after);
  if (changes.length === 0) {
    return h('p', { class: 'quiet summary' }, 'The files inside are the same. Only their dates, their order or the way they are packed may differ.');
  }
  const counts = (Object.keys(WORDS) as ArchiveChange['kind'][])
    .map((kind) => [changes.filter((change) => change.kind === kind).length, WORDS[kind]] as const)
    .filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`);
  return h('div', { class: 'archive-changes' },
    h('p', { class: 'quiet' }, [...counts, same > 0 && `${same} the same`].filter(Boolean).join(' · ')),
    list(changes.slice(0, SHOWN).map((change) => row(change.path, sizes(change), change.kind)), changes.length));
}
