import type { ShownPart, TextPart } from '../../core/formats/markdown.ts';
import type { CodeView } from '../../shared/codeView.ts';
import { documentPairs, documentSide, type Gap, type Side, tableSide } from '../../shared/previewSides.ts';
import type { BlockView } from '../../shared/protocol.ts';
import { codeText } from '../common/code.ts';
import { h } from '../common/dom.ts';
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

function documentView(parts: readonly (ShownPart | Gap)[]): HTMLElement[] {
  const children: HTMLElement[] = [];
  let group: ShownPart['kind'] | null = null;
  let last: ShownPart | undefined;
  for (const [index, part] of parts.entries()) {
    if (part.kind === 'gap') {
      const next = parts[index + 1];
      const isInside = group !== null && next?.kind === group && !next.first;
      const box = isInside ? children.at(-1)! : null;
      const row = box?.querySelector('tbody');
      if (row) row.append(h('tr', {}, h('td', { class: 'gap', attributes: { colspan: '1000' } }, part.text)));
      else if (box) box.append(h('div', { class: 'gap' }, part.text));
      else children.push(h('div', { class: 'gap' }, part.text));
      continue;
    }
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

const PLURAL = (count: number, one: string, many: string) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

/** The text of a block the way its readers will see it, in any of the views. */
export function blockPreview({ id, title, preview, added, removed }: BlockView, view: CodeView): HTMLElement {
  const change = preview!;
  const pieces = 'rows' in change ? change.rows : change.parts;
  const has = (kind: ShownPart['change']) => pieces.some((piece) => piece.change === kind);
  const alone = pieces.every((piece) => piece.change === pieces[0]!.change);
  const key = `diff:${id}`;
  const box = (label: string, name: string, ...children: (HTMLElement | false)[]) => h('div', {
    class: `prose scroll ${name}`.trim(), key, attributes: { tabindex: '0', role: 'region', 'aria-label': `${label}: ${title}` },
  }, ...children, change.hidden > 0 && h('p', { class: 'unseen' },
    `${PLURAL(change.hidden, 'changed line makes', 'changed lines make')} no difference here. ${added + removed > 0 ? 'Turn off Preview to see the source.' : ''}`));
  const missing = (side: Side, count: number) => count > 0 && h('p', { class: 'unseen' },
    `${PLURAL(count, 'column was', 'columns were')} ${side === 'new' ? 'deleted' : 'added later'}.`);

  if ((view === 'new' && pieces.length > 0 && pieces.every((piece) => piece.change === 'removed')) ||
      (view === 'old' && pieces.length > 0 && pieces.every((piece) => piece.change === 'added'))) {
    return h('p', { class: 'note' }, view === 'new' ? 'This was deleted.' : 'This is new. There was nothing here before.');
  }
  // With one version only there is nothing to put next to it.
  if (view === 'changes' || (view === 'sideBySide' && alone && !has('same') && !pieces.some((piece) => piece.change === 'changed'))) {
    return box('Preview', alone ? 'single' : '', ...('rows' in change ? [tableView(change)] : documentView(change.parts)));
  }
  if (view !== 'sideBySide') {
    const name = `${view === 'new' ? 'New' : 'Old'} text`;
    if (!('rows' in change)) return box(name, 'single one-side', ...documentView(documentSide(change.parts, view)));
    const side = tableSide(change, view, false);
    return box(name, 'single one-side', tableView(side), missing(view, side.missing));
  }
  const half = (side: Side, children: HTMLElement[]) => h('div', { class: `half ${side}${children.length === 0 ? ' missing' : ''}` }, ...children);
  return box('Old and new text', 'pairs', ...('rows' in change
    ? (['old', 'new'] as const).map((side) => half(side, [tableView(tableSide(change, side, true))]))
    : documentPairs(change.parts).flatMap((pair) => [half('old', documentView(pair.old)), half('new', documentView(pair.new))])));
}
