import type { ShownPart, TextPart } from '../core/markdown.ts';
import type { BlockView } from '../shared/protocol.ts';
import { codeText } from './code.ts';
import { h } from './dom.ts';
import { tableView } from './table.ts';

function textPart({ text, styles, href, mark }: TextPart): HTMLElement {
  const isImage = styles.includes('image');
  return h('span', {
    class: [...styles.map((style) => `md-${style}`), mark && 'mark'].filter(Boolean).join(' '),
    // Links lead nowhere from here; where they would go is there to be read.
    ...(href !== undefined && { title: href }),
  }, ...codeText(text), href !== undefined && (mark || isImage) && h('span', { class: 'quiet' }, ' (', ...codeText(href), ')'));
}

function partView(part: ShownPart, table: boolean): HTMLElement {
  const { kind, level, marker, cells, align, first, change, renumbered } = part;
  const name = `part-${kind} ${change}`;
  if (table) {
    return h('tr', { class: name }, ...cells.map((cell, index) => {
      const element = h(first ? 'th' : 'td', {}, ...cell.map(textPart));
      element.style.textAlign = align[index] ?? '';
      return element;
    }));
  }
  const element = h('div', {
    class: `${name}${level > 0 ? ` level-${level}` : ''}${part.quote > 0 ? ' quoted' : ''}`,
    ...(level > 0 && { attributes: { role: 'heading', 'aria-level': String(Math.min(level + 2, 6)) } }),
  },
    marker && h('span', { class: `marker${renumbered ? ' renumbered' : ''}`, ...(renumbered && { title: 'It had another number before' }) }, marker),
    kind === 'rule' ? h('hr') : h('span', { class: 'content' }, ...(cells[0] ?? []).map(textPart)));
  element.style.setProperty('--depth', String(part.depth));
  element.style.setProperty('--quote', String(part.quote));
  return element;
}

/** What changed, told also to those who cannot see the colors. */
function spoken(element: HTMLElement, change: ShownPart['change']): HTMLElement {
  if (change === 'same') return element;
  const word = h('span', { class: 'spoken' }, change === 'added' ? 'Added: ' : 'Removed: ');
  (element instanceof HTMLTableRowElement ? element.cells[0] ?? element : element).prepend(word);
  return element;
}

function documentView(parts: readonly ShownPart[]): HTMLElement[] {
  const children: HTMLElement[] = [];
  let group: ShownPart['kind'] | null = null;
  let last: ShownPart | undefined;
  for (const part of parts) {
    const grouped = part.kind === 'row' || part.kind === 'code' || part.kind === 'html';
    if (!grouped) {
      children.push(spoken(partView(part, false), part.change));
      group = null;
    } else {
      // Two versions of a first line belong to the same table.
      if (group !== part.kind || (part.first && !last?.first)) {
        children.push(part.kind === 'row' ? h('table', {}, h('tbody')) : h('div', { class: `${part.kind}-box` }));
        children.at(-1)!.style.setProperty('--depth', String(part.depth));
      }
      const box = children.at(-1)!;
      (box.querySelector('tbody') ?? box).append(spoken(partView(part, part.kind === 'row'), part.change));
      group = part.kind;
    }
    last = part;
  }
  return children;
}

/** The text of a block the way its readers will see it. */
export function blockPreview({ id, title, preview, added, removed }: BlockView): HTMLElement {
  const { hidden } = preview!;
  const pieces = 'rows' in preview! ? preview.rows : preview!.parts;
  const alone = pieces.every(({ change }) => change === pieces[0]!.change);
  const children = 'rows' in preview! ? [tableView(preview)] : documentView(preview!.parts);
  const lines = hidden === 1 ? '1 changed line makes' : `${hidden} changed lines make`;
  return h('div', {
    class: `prose scroll${alone ? ' single' : ''}`, key: `diff:${id}`,
    attributes: { tabindex: '0', role: 'region', 'aria-label': `Preview: ${title}` },
  },
    ...children,
    hidden > 0 && h('p', { class: 'unseen' }, `${lines} no difference here. ${added + removed > 0 ? 'See Changes for the source.' : ''}`));
}
