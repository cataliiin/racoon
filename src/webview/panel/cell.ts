import type { CellChange, ShownOutput, Versions } from '../../core/formats/notebook.ts';
import type { CodeView } from '../../shared/codeView.ts';
import { codeText } from '../common/code.ts';
import { h } from '../common/dom.ts';

/** What the user folded or unfolded, to be kept when the card is made again. */
const folds = new Map<string, boolean>();

const STATES: Record<Versions<unknown>['change'], string> = { same: 'the same', added: 'new', removed: 'deleted', changed: 'changed' };

function outputView({ name, text, image, isCut }: ShownOutput): HTMLElement {
  return h('div', { class: 'output' },
    h('div', { class: 'quiet' }, name),
    image !== null && h('img', { attributes: { src: image, alt: name, draggable: 'false' } }),
    text !== '' && h('pre', { attributes: { tabindex: '0' } }, ...codeText(text)),
    isCut && h('p', { class: 'quiet' }, text === '' ? 'This kind of output cannot be shown here.' : 'Only the start is shown.'));
}

function section<T>(key: string, title: string, versions: Versions<T>, view: CodeView, show: (value: T) => HTMLElement[], note: string): HTMLElement {
  const { change, old, new: now } = versions;
  const both = old !== null && now !== null;
  const sides = (['old', 'new'] as const).filter((side) => versions[side] !== null &&
    (!both || (change === 'same' ? side === 'new' : (view !== 'new' && view !== 'old') || view === side)));
  const element = h('details', { class: `cell-part ${change}` },
    h('summary', { key }, `${title} `, h('span', { class: 'quiet' }, `· ${STATES[change]}`)),
    h('div', { class: 'versions' }, ...sides.map((side) => h('div', { class: `version ${side}` },
      both && change !== 'same' && h('div', { class: 'quiet' }, side === 'old' ? 'Old' : 'New'), ...show(versions[side]!)))),
    note !== '' && h('p', { class: 'quiet' }, note));
  // What did not change is only there to be looked up.
  element.open = folds.get(key) ?? change !== 'same';
  element.addEventListener('toggle', () => folds.set(key, element.open));
  return element;
}

/** What belongs to a cell besides its code or text. */
export function cellParts(id: string, { outputs, settings }: CellChange, view: CodeView): HTMLElement[] {
  const parts: HTMLElement[] = [];
  if (outputs) {
    const { unseen, change } = outputs;
    const note = unseen.length === 0 ? '' : change === 'changed' ? `Changed too, but not shown: ${unseen.join(', ')}.` : change === 'same' ? '' : `Not shown: ${unseen.join(', ')}.`;
    parts.push(section(`outputs:${id}`, 'Output', outputs, view, (list) => list.map(outputView), note));
  }
  if (settings) {
    parts.push(section(`settings:${id}`, 'Cell settings', settings, view, (text) => [h('pre', { attributes: { tabindex: '0' } }, ...codeText(text))], ''));
  }
  return parts;
}
