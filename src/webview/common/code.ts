import { type CodeView, oneSide, sideBySide } from '../../shared/codeView.ts';
import type { BlockView, LineView } from '../../shared/protocol.ts';
import { h } from './dom.ts';

// Characters that can hide or reorder code without being seen.
const INVISIBLE = /([\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff])/;

export function codeText(text: string): (Node | string)[] {
  return text.split(INVISIBLE).filter(Boolean).map((part) => {
    if (!INVISIBLE.test(part)) return part;
    const code = part.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    return h('span', { class: 'invisible', title: 'Invisible character' }, code === '000D' ? 'CR' : `U+${code}`);
  });
}

/** `side`: the line is shown among those of one version only. */
function codeLine(line: LineView, side?: 'new' | 'old'): HTMLElement {
  const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' ';
  return h(
    'div',
    {
      class: `line ${line.kind}`,
      attributes: {
        ...(side !== 'new' && line.oldNo !== null && { 'data-old': String(line.oldNo) }),
        ...(side !== 'old' && line.newNo !== null && { 'data-new': String(line.newNo) }),
      },
    },
    side !== 'new' && h('span', { class: 'number' }, String(line.oldNo ?? '')),
    side !== 'old' && h('span', { class: 'number' }, String(line.newNo ?? '')),
    h('span', { class: 'sign' }, sign),
    h(
      'code',
      {},
      ...line.spans.map(([text, style, mark]) =>
        h('span', { class: `${style && `t-${style}`}${mark ? ' mark' : ''}`.trim() }, ...codeText(text)),
      ),
    ),
  );
}

function pane(lines: readonly (LineView | null)[], label: string, key: string, name: string, side?: 'new' | 'old'): HTMLElement {
  return h('div', { class: `diff ${name}`.trim(), key, attributes: { tabindex: '0', role: 'region', 'aria-label': label } },
    h('div', { class: 'lines' }, ...lines.map((line) =>
      (line ? codeLine(line, side) : h('div', { class: 'line missing' }, h('code', {}, ' '))))));
}

/** The code of a block, the way the user wants to see it. */
export function blockCode({ id, title, lines, reverted }: Pick<BlockView, 'id' | 'title' | 'lines' | 'reverted'>, view: CodeView, isNews = false): HTMLElement {
  const key = `diff:${id}`;
  // Compared with a version that is not a file anywhere, only the new lines have numbers.
  if (isNews && view !== 'sideBySide') return pane(lines, `What is new: ${title}`, key, 'news-lines', 'new');
  const has = (kind: LineView['kind']) => lines.some((line) => line.kind === kind);
  // With one version only there is nothing to put next to it. What was reverted is about both.
  const twoSided = has('context') || (has('added') && has('removed'));
  if (view === 'changes' || reverted || (view === 'sideBySide' && !twoSided)) {
    return pane(lines, `Code: ${title}`, key, '');
  }
  if (view !== 'sideBySide') {
    if (!has('context') && !has(view === 'new' ? 'added' : 'removed')) {
      return h('p', { class: 'note' }, view === 'new' ? 'This code was deleted.' : 'This code is new. There was nothing here before.');
    }
    return pane(oneSide(lines, view), `${view === 'new' ? 'New' : 'Old'} code: ${title}`, key, 'single', view);
  }
  const rows = sideBySide(lines);
  const left = pane(rows.map((row) => row.old), `Old code: ${title}`, `old:${id}`, '', 'old');
  const right = pane(rows.map((row) => row.new), `New code: ${title}`, key, '', 'new');
  // Long lines are compared at the same place.
  const follow = (from: HTMLElement, to: HTMLElement) => from.addEventListener('scroll', () => {
    if (to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
  });
  follow(left, right);
  follow(right, left);
  return h('div', { class: 'split' }, left, right);
}

export function proposedCode(code: readonly LineView[]): HTMLElement {
  if (code.length === 0) return h('p', { class: 'note' }, 'Delete this code.');
  return h(
    'div',
    { class: 'diff proposed', attributes: { tabindex: '0', role: 'region', 'aria-label': 'Your changes to the code' } },
    h('div', { class: 'lines' }, ...code.map((line) => codeLine(line))),
  );
}

export function plainCode(code: string): HTMLElement {
  return h('pre', { attributes: { tabindex: '0' } }, h('code', {}, ...codeText(code)));
}
