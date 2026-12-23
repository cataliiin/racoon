import type { LineView } from '../shared/protocol.ts';
import { h } from './dom.ts';

// Characters that can hide or reorder code without being seen.
// eslint-disable-next-line no-control-regex
const INVISIBLE = /([\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff])/;

export function codeText(text: string): (Node | string)[] {
  return text.split(INVISIBLE).filter(Boolean).map((part) => {
    if (!INVISIBLE.test(part)) return part;
    const code = part.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    return h('span', { class: 'invisible', title: 'Invisible character' }, code === '000D' ? 'CR' : `U+${code}`);
  });
}

export function codeLine(line: LineView): HTMLElement {
  const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' ';
  return h(
    'div',
    { class: `line ${line.kind}` },
    h('span', { class: 'number' }, String(line.oldNo ?? '')),
    h('span', { class: 'number' }, String(line.newNo ?? '')),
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

export function proposedCode(code: readonly LineView[]): HTMLElement {
  if (code.length === 0) return h('p', { class: 'note' }, 'Delete this code.');
  return h(
    'div',
    { class: 'diff proposed', attributes: { tabindex: '0', role: 'region', 'aria-label': 'Your changes to the code' } },
    h('div', { class: 'lines' }, ...code.map(codeLine)),
  );
}

export function plainCode(code: string): HTMLElement {
  return h('pre', { attributes: { tabindex: '0' } }, h('code', {}, ...codeText(code)));
}
