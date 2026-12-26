import { CODE_VIEWS, type CodeView, type ReviewView } from '../../shared/codeView.ts';
import type { FileView, PanelState, ThreadView } from '../../shared/protocol.ts';
import { button, focusKey, h } from '../common/dom.ts';
import { mediaPreview } from './media.ts';
import { app, entries, inOld, page, post, render, withKey } from './page.ts';
import { cardOf } from './reading.ts';

// How the code is shown: the changes, one version alone, the formatted text.

const VIEWS: Record<CodeView, readonly [label: string, title: string]> = {
  changes: ['Changes', 'Deleted and added lines, one below the other'],
  sideBySide: ['Side by side', 'The old code on the left, the new code on the right'],
  new: ['New', 'Only the code as it is after the change'],
  old: ['Old', 'Only the code as it was before the change'],
};

export function preview(file: FileView): HTMLElement {
  return mediaPreview(file, page.state!.view, (path, version) => post({ type: 'media', path, version }));
}

/** Text and tables can be shown the way they are meant to be seen, in every view. */
export function hasPreview(file: FileView): boolean {
  return file.blocks.some((block) => block.preview);
}

/** The view to go back to from the old code. */
let reviewView: ReviewView = 'changes';

let refused: ReturnType<typeof setTimeout> | undefined;

/** Lights up the reason why a shortcut did nothing. */
export function refuse(): void {
  clearTimeout(refused);
  refused = setTimeout(() => {
    refused = undefined;
    if (inOld()) render();
  }, 5000);
  render();
}

export function oldNote(): HTMLElement {
  return h('div', { class: `row old-note${refused ? ' refused' : ''}`, attributes: { role: 'status' } },
    h('span', {}, 'This is the old code, only for reading. You can only comment on the current code.'),
    button('Back to current code', () => {
      const view = reviewView;
      show(view, page.state!.preview);
      focusKey(`view:${view}`);
    }, { key: 'leave-old', class: 'link' }));
}

export function followingView(view: CodeView): CodeView {
  return CODE_VIEWS[(CODE_VIEWS.indexOf(view) + 1) % CODE_VIEWS.length]!;
}

export function show(view: CodeView, preview: boolean): void {
  if (!page.state || (page.state.view === view && page.state.preview === preview)) return;
  // What is being read stays where it is, even when the blocks above change their height.
  const top = app.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  const seen = [...app.querySelectorAll<HTMLElement>('[data-block]')].find((card) => card.getBoundingClientRect().bottom > top + 40);
  const place = seen?.getBoundingClientRect().top ?? 0;
  if (view === 'old' && page.state.view !== 'old') reviewView = page.state.view;
  clearTimeout(refused);
  refused = undefined;
  if (view !== page.state.view) post({ type: 'view', view });
  if (preview !== page.state.preview) post({ type: 'preview', on: preview });
  page.state = { ...page.state, view, preview };
  page.rendered = visible(page.state);
  render();
  const card = cardOf(seen?.dataset['block'] ?? null);
  if (card) window.scrollBy(0, card.getBoundingClientRect().top - place);
}

export function viewSelector({ view: current, preview }: PanelState): HTMLElement {
  const next = followingView(current);
  return h('div', { class: 'views', attributes: { role: 'group', 'aria-label': 'How to show the code' } },
    ...CODE_VIEWS.map((view) => button(VIEWS[view][0], () => show(view, preview), {
      key: `view:${view}`, class: 'view', pressed: view === current,
      title: withKey(VIEWS[view][1], view === next ? page.hints.view : undefined),
    })),
    // Takes the place of the others when there is no room for them.
    button(`${VIEWS[current][0]} ⇄`, () => show(next, preview), {
      key: 'next-view', class: 'view compact', title: withKey(`Show: ${VIEWS[next][0]}`, page.hints.view),
    }));
}

/** A box to tick, next to the views it applies to. */
export function previewSwitch({ view, preview }: PanelState): HTMLElement {
  const element = button('Preview', () => show(view, !preview), {
    key: 'preview', class: 'tool check', title: withKey('Formatted text and tables instead of the source, in every view', page.hints.preview),
  });
  element.setAttribute('role', 'checkbox');
  element.setAttribute('aria-checked', String(preview));
  return element;
}

/** Everything visible except the text in open editors, which is already on screen. */
export function visible(next: PanelState): string {
  const writing = [...entries.values()].some(({ editor }) => editor);
  return JSON.stringify(next, (name, value: unknown) => {
    if (name !== 'threads' && name !== 'comments') return value;
    return (value as ThreadView[]).map((thread) =>
      thread.state === 'draft' ? { ...thread, comment: '', ...(writing && { code: null, text: null, outside: [] }) } : thread,
    );
  });
}
