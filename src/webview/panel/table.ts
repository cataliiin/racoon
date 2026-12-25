import type { TableCell, TableChange } from '../../core/formats/csv.ts';
import type { TableSide } from '../../shared/previewSides.ts';
import { codeText } from '../common/code.ts';
import { h } from '../common/dom.ts';

const SPOKEN: Partial<Record<TableCell['change'], string>> = { added: 'Added: ', removed: 'Removed: ' };

const spoken = (text: string | undefined) => text !== undefined && h('span', { class: 'spoken' }, text);

const valueOf = (text: string) => (text === '' ? [h('span', { class: 'quiet' }, '(empty)')] : codeText(text));

function cellView(tag: 'th' | 'td', { text, change, was }: TableCell): HTMLElement {
  if (was === undefined) return h(tag, { class: change === 'same' ? '' : `cell-${change}` }, spoken(SPOKEN[change]), ...codeText(text));
  return h(tag, { class: 'cell-changed' },
    h('del', {}, spoken('Before: '), ...valueOf(was)), h('span', { class: 'quiet arrow', attributes: { 'aria-hidden': 'true' } }, ' → '),
    h('ins', {}, spoken('Now: '), ...valueOf(text)));
}

/** Both versions in one, or one of them alone. */
export function tableView({ head, rows }: TableChange | TableSide): HTMLElement {
  return h('table', { class: 'values' },
    head && h('thead', {}, h('tr', {}, h('td', { class: 'quiet row-line' }), ...head.map((cell) => cellView('th', cell)))),
    h('tbody', {}, ...rows.map((row) => {
      // Keeps the rows of the two versions next to each other.
      if (row === null) return h('tr', { class: 'missing' }, h('td', { attributes: { colspan: '1000' } }, '\u00a0'));
      if ('kind' in row) return h('tr', {}, h('td', { class: 'gap', attributes: { colspan: '1000' } }, row.text));
      const { change, line, cells } = row;
      return h('tr', { class: change === 'added' || change === 'removed' ? change : '' },
        h('td', { class: 'quiet row-line', title: `Line ${line}` }, spoken(SPOKEN[change]), String(line)), ...cells.map((cell) => cellView('td', cell)));
    })));
}
