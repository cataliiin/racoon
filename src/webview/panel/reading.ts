import type { BlockView } from '../../shared/protocol.ts';
import { bringIntoView, bringToTop } from '../common/dom.ts';
import { announce, app, folds, isFolded, page, PARTS, partsOf, post, render, whole } from './page.ts';

// Which block is being read, and how to get to another one.

/**
 * The bar of a long block stays in sight while the block is read. The box around, which scrolls
 * sideways, keeps `position: sticky` from doing it.
 */
export function placeBars(): void {
  const top = app.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  // All are measured first: a change in between would make the page be laid out again for each.
  const bars = [...app.querySelectorAll<HTMLElement>('.part-bar')].map((bar) => {
    const { top: start, height } = bar.parentElement!.getBoundingClientRect();
    return { bar, by: Math.max(0, Math.min(top - start, height - bar.offsetHeight)) };
  });
  for (const { bar, by } of bars) {
    bar.style.transform = by > 0 ? `translateY(${by}px)` : '';
    bar.classList.toggle('stuck', by > 0);
  }
}

window.addEventListener('scroll', placeBars, { passive: true });

window.addEventListener('scroll', () => leaveUnseen(), { passive: true });

window.addEventListener('resize', placeBars);

export function cardOf(id: string | null): HTMLElement | null {
  if (id === null) return null;
  return app.querySelector<HTMLElement>(`[data-block="${CSS.escape(id)}"]`) ??
    // Its parts are folded.
    (partsOf(page.state?.file).some((part) => part.id === id) ? app.querySelector<HTMLElement>('.piece') : null);
}

export function setActive(id: string): void {
  if (page.activeId === id) return;
  whole.chooser.keepIn(id);
  const before = cardOf(page.activeId);
  page.activeId = id;
  const card = cardOf(id);
  before?.classList.remove('active');
  before?.removeAttribute('aria-current');
  before?.closest('.piece')?.classList.remove('active');
  card?.classList.add('active');
  card?.setAttribute('aria-current', 'true');
  const piece = card?.closest('.piece');
  piece?.classList.add('active');
  piece?.querySelector(':scope > .actions')?.replaceWith(whole.pieceActions(partsOf(page.state?.file)));
  announce();
}

/** The part of the window between the two bars. */
function readingArea(): { top: number; bottom: number } {
  return {
    top: app.querySelector('header')?.getBoundingClientRect().bottom ?? 0,
    bottom: app.querySelector('footer')?.getBoundingClientRect().top ?? window.innerHeight,
  };
}

/** Cards count as seen from a couple of lines on. */
export function isInSight(card: HTMLElement): boolean {
  const { top, bottom } = readingArea();
  const box = card.getBoundingClientRect();
  return Math.min(box.bottom, bottom) - Math.max(box.top, top) >= Math.min(box.height, 24);
}

export function cardsInSight(): HTMLElement[] {
  return [...app.querySelectorAll<HTMLElement>('main [data-block]')].filter(isInSight);
}

/** Shortcuts are never about something out of sight: the user chooses again. Only what is being written stays chosen. */
export function leaveUnseen(): void {
  const card = cardOf(page.activeId);
  if (!card || isInSight(card)) return;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && card.contains(focused)) {
    if (focused instanceof HTMLTextAreaElement || focused.closest('.cm-editor')) return;
    focused.blur();
  }
  page.activeId = null;
  page.announcedId = null;
  whole.chooser.clear();
  card.classList.remove('active');
  card.removeAttribute('aria-current');
}

export function goTo(id: string): void {
  setActive(id);
  const card = cardOf(id);
  // A new file starts with its name, not with its first line.
  if (card && partsOf(page.state?.file)[0]?.id === id) bringToTop(card.closest<HTMLElement>('.piece')!);
  // From one block of a new file to the next, the page moves only as much as it takes.
  else if (card?.classList.contains('file-part')) bringIntoView(card);
  else if (card) bringToTop(card);
  // The code gets the focus, so that the arrows scroll it.
  (card?.querySelector<HTMLElement>('.diff, .prose') ?? card?.querySelector<HTMLElement>('.head'))?.focus({ preventScroll: true });
}

/** Goes to a block the user asked for, with its code in sight. */
export function read(id: string): void {
  const block = page.state?.file?.blocks.find((candidate) => candidate.id === id);
  if (block && isFolded(block)) {
    if (partsOf(page.state?.file).includes(block)) folds.set(PARTS, true);
    else folds.set(id, false);
    render();
  }
  goTo(id);
}

/** With no active block, the one to start from: in sight if there is one, or else the first on the way. */
function firstStop(by: 1 | -1): BlockView | undefined {
  const { top, bottom } = readingArea();
  const stops = (page.state?.file?.blocks ?? []).filter((block) => page.state?.withOk || block.status !== 'ok').flatMap((block) => {
    const card = cardOf(block.id);
    return card ? [{ block, card, box: card.getBoundingClientRect() }] : [];
  });
  const seen = stops.filter(({ card }) => isInSight(card));
  const found = seen.find(({ box }) => box.top >= top) ?? seen[0] ??
    (by === 1 ? stops.find(({ box }) => box.top >= bottom) : stops.findLast(({ box }) => box.bottom <= top));
  return found?.block;
}

export function step(by: 1 | -1): void {
  if (page.activeId === null) {
    const start = firstStop(by);
    return start ? read(start.id) : post({ type: by === 1 ? 'nextFile' : 'previousFile' });
  }
  if (by === 1 && page.state?.hasAnswers) return post({ type: 'nextAnswer' });
  const blocks = page.state?.file?.blocks ?? [];
  const index = blocks.findIndex((block) => block.id === page.activeId);
  const others = by === 1 ? blocks.slice(index + 1) : blocks.slice(0, Math.max(index, 0)).reverse();
  const target = others.find((block) => page.state?.withOk || block.status !== 'ok');
  if (target) read(target.id);
  else post({ type: by === 1 ? 'nextFile' : 'previousFile' });
}
