import type { BlockView } from '../../shared/protocol.ts';
import type { LineRange } from '../../core/types.ts';
import { bringIntoView, button } from '../common/dom.ts';

/** One line on screen that can be commented on. */
interface Place {
  readonly block: BlockView;
  readonly side: LineRange['side'];
  readonly number: number;
  readonly row: HTMLElement;
}

/** The lines chosen last: `to` is the one that moves. */
interface Chosen {
  readonly blockId: string;
  readonly side: LineRange['side'];
  readonly from: number;
  readonly to: number;
}

export function rangeText({ side, start, count }: LineRange): string {
  return `${side === 'old' ? 'deleted ' : ''}${count === 1 ? `line ${start}` : `lines ${start}-${start + count - 1}`}`;
}

/** Where a line is in the code of a block, or null when this view does not show it. */
export function rowOf(code: ParentNode, side: LineRange['side'], number: number): HTMLElement | null {
  return code.querySelector(side === 'old' ? `.line.removed[data-old="${number}"]` : `.line[data-new="${number}"]`);
}

/** Choosing lines with the mouse and the keyboard, and the + that opens a comment on them. */
export class LineChooser {
  readonly #app: HTMLElement;
  readonly #blocks: () => readonly BlockView[];
  readonly #open: (block: BlockView, lines: LineRange) => void;
  readonly #activate: (blockId: string) => void;
  /** Lines are what a comment is mostly about here, so a click on the code chooses one too. */
  readonly #isPrimary: () => boolean;
  readonly #plus: HTMLButtonElement;
  #chosen: Chosen | null = null;
  #dragging: 'plus' | 'number' | null = null;
  #shortcut: string | undefined;

  constructor(app: HTMLElement, options: {
    blocks: () => readonly BlockView[];
    open: (block: BlockView, lines: LineRange) => void;
    activate: (blockId: string) => void;
    isPrimary: () => boolean;
  }) {
    this.#app = app;
    this.#blocks = options.blocks;
    this.#open = options.open;
    this.#activate = options.activate;
    this.#isPrimary = options.isPrimary;
    // A click from the keyboard; the mouse may still go on to other lines.
    this.#plus = button('+', () => this.#comment(this.#placeAt(this.#plus)), { key: 'plus', class: 'add' });
    this.#plus.tabIndex = -1;
    app.addEventListener('mouseover', (event) => this.#over(event));
    app.addEventListener('mouseleave', () => this.#dragging === null && this.#showPlus(null));
    app.addEventListener('mousedown', (event) => this.#down(event));
    app.addEventListener('click', (event) => this.#click(event));
    app.addEventListener('keydown', (event) => this.#key(event));
    window.addEventListener('mouseup', () => this.#up());
  }

  /** What the shortcut for a comment is about now: the lines chosen, or the text selected. */
  current(): { readonly block: BlockView; readonly lines: LineRange } | null {
    return this.#selected() ?? this.#ofChosen();
  }

  clear(): void {
    this.#chosen = null;
    this.paint();
  }

  /** Other lines than those of this block are no longer chosen. */
  keepIn(blockId: string | null): void {
    if (this.#chosen && this.#chosen.blockId !== blockId) this.clear();
  }

  /** Shows what is chosen, also after the page was made again. */
  paint(shortcut = this.#shortcut): void {
    this.#shortcut = shortcut;
    for (const row of this.#app.querySelectorAll('.line.chosen')) row.classList.remove('chosen');
    const found = this.#ofChosen();
    if (!found) {
      this.#chosen = null;
      this.#showPlus(null);
      return;
    }
    const { side, start, count } = found.lines;
    const card = this.#cardOf(found.block.id);
    for (let number = start; card && number < start + count; number++) rowOf(card, side, number)?.classList.add('chosen');
    this.#showPlus(card && this.#placeAt(rowOf(card, side, this.#chosen!.to)));
  }

  #cardOf(id: string): HTMLElement | null {
    return this.#app.querySelector(`[data-block="${CSS.escape(id)}"]`);
  }

  #ofChosen(): { block: BlockView; lines: LineRange } | null {
    if (!this.#chosen) return null;
    const { blockId, side, from, to } = this.#chosen;
    const block = this.#blocks().find(({ id }) => id === blockId);
    const card = block && this.#cardOf(blockId);
    if (!card || !this.#placeAt(rowOf(card, side, to))) return null;
    return { block, lines: { side, start: Math.min(from, to), count: Math.abs(from - to) + 1 } };
  }

  #placeAt(target: EventTarget | null): Place | null {
    const row = target instanceof Element ? target.closest<HTMLElement>('.line') : null;
    if (!row || row.closest('.proposed, .line-note, .notes')) return null;
    const id = row.closest<HTMLElement>('[data-block]')?.dataset['block'];
    const block = this.#blocks().find((other) => other.id === id);
    if (!block?.commentable || block.status === 'ok') return null;
    const side = row.classList.contains('removed') ? 'old' : 'new';
    const number = Number(row.dataset[side]);
    const { first, last } = block.commentable;
    return number > 0 && (side === 'old' || (number >= first && number <= last)) ? { block, side, number, row } : null;
  }

  /** The lines with some of the selected text. */
  #selected(): { block: BlockView; lines: LineRange } | null {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    const textIn = ({ row }: Place) => {
      const part = document.createRange();
      part.selectNodeContents(row.querySelector('code') ?? row);
      if (part.comparePoint(range.startContainer, range.startOffset) === 0) part.setStart(range.startContainer, range.startOffset);
      if (part.comparePoint(range.endContainer, range.endOffset) === 0) part.setEnd(range.endContainer, range.endOffset);
      return part.toString();
    };
    const touched = [...this.#app.querySelectorAll('.line')].filter((row) => range.intersectsNode(row))
      .map((row) => this.#placeAt(row)).filter((place) => place !== null);
    // Selecting whole lines goes on to the start of the next one.
    while (touched.length > 1 && textIn(touched.at(-1)!) === '') touched.pop();
    const [first] = touched;
    if (!first) return null;
    const inBlock = touched.filter(({ block }) => block === first.block);
    const current = inBlock.filter(({ side }) => side === 'new');
    const numbers = (current.length > 0 ? current : inBlock).map(({ number }) => number);
    const start = Math.min(...numbers);
    return { block: first.block, lines: { side: current.length > 0 ? 'new' : 'old', start, count: Math.max(...numbers) - start + 1 } };
  }

  #showPlus(place: Place | null): void {
    if (!place) {
      this.#plus.remove();
      return;
    }
    const chosen = this.#isChosen(place) ? this.#ofChosen() : null;
    const title = `Comment on ${rangeText(chosen?.lines ?? { side: place.side, start: place.number, count: 1 })}`;
    this.#plus.title = chosen && this.#shortcut ? `${title} (${this.#shortcut})` : `${title}. Drag to choose more lines.`;
    this.#plus.setAttribute('aria-label', title);
    const gutter = [...place.row.querySelectorAll('.number')].at(-1);
    if (this.#plus.parentElement !== gutter) gutter?.append(this.#plus);
  }

  #isChosen({ block, side, number }: Place): boolean {
    if (!this.#chosen) return false;
    const { blockId, side: other, from, to } = this.#chosen;
    return block.id === blockId && side === other && number >= Math.min(from, to) && number <= Math.max(from, to);
  }

  #choose({ block, side, number }: Place, extend = false): void {
    const last = this.#chosen;
    if (extend && last?.blockId === block.id && last.side !== side) return;
    const from = extend && last?.blockId === block.id ? last.from : number;
    this.#chosen = { blockId: block.id, side, from, to: number };
    this.#activate(block.id);
    this.paint();
  }

  #comment(place: Place | null): void {
    if (!place) return;
    const chosen = this.#isChosen(place) ? this.#ofChosen() : null;
    const lines = chosen?.lines ?? { side: place.side, start: place.number, count: 1 };
    this.#open(place.block, lines);
  }

  #over({ target, buttons }: MouseEvent): void {
    const place = this.#placeAt(target);
    if (this.#dragging !== null && buttons % 2 === 1) {
      if (place && place.block.id === this.#chosen?.blockId) this.#choose(place, true);
      return;
    }
    if (place) this.#showPlus(place);
    // Between lines the + stays with what is chosen.
    else if (!(target instanceof Element && target.closest('.line'))) this.paint();
  }

  #down(event: MouseEvent): void {
    const { target, shiftKey, button: pressed } = event;
    if (pressed !== 0 || !(target instanceof Element)) return;
    const place = this.#placeAt(target);
    if (!place) return;
    if (shiftKey && this.#chosen?.blockId === place.block.id) {
      // Not a selection of text.
      event.preventDefault();
      this.#choose(place, true);
      return;
    }
    const onPlus = target.closest('.add') !== null;
    if (!onPlus && !target.closest('.number')) return;
    event.preventDefault();
    this.#dragging = onPlus ? 'plus' : 'number';
    if (!onPlus || !this.#isChosen(place)) this.#choose(place);
  }

  #up(): void {
    const from = this.#dragging;
    this.#dragging = null;
    const chosen = from === 'plus' ? this.#ofChosen() : null;
    if (!chosen) return;
    this.#open(chosen.block, chosen.lines);
  }

  #click({ target, shiftKey, detail }: MouseEvent): void {
    // With the mouse, everything about numbers and the + is done by now.
    if (detail === 0 || shiftKey || !this.#isPrimary() || !(target instanceof Element) || target.closest('.number, button')) return;
    const place = this.#placeAt(target);
    if (place && document.getSelection()?.isCollapsed !== false) this.#choose(place);
  }

  #key(event: KeyboardEvent): void {
    const { key, target, shiftKey } = event;
    if (event.ctrlKey || event.metaKey || event.altKey || !(target instanceof Element)) return;
    if (!target.closest('.diff') || target.closest('button, textarea, input, summary, .line-note, .cm-editor, .proposed')) return;
    if (key === 'Escape' && this.#chosen) {
      event.preventDefault();
      this.clear();
      return;
    }
    const by = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
    if (key !== 'Enter' && (by === 0 || !this.#chosen)) return;
    const chosen = this.#ofChosen();
    if (key === 'Enter' && chosen) {
      event.preventDefault();
      this.#open(chosen.block, chosen.lines);
      return;
    }
    const block = target.closest('[data-block]');
    // One line after another, also over to the next block of a file that is read as one.
    const rows = [...(this.#isPrimary() && !shiftKey ? this.#app : block ?? this.#app).querySelectorAll('.line')]
      .map((row) => this.#placeAt(row)).filter((place) => place !== null);
    const at = rows.findIndex((place) => place.block.id === this.#chosen?.blockId && place.side === this.#chosen.side && place.number === this.#chosen.to);
    const area = [document.querySelector('header')?.getBoundingClientRect().bottom ?? 0, document.querySelector('footer')?.getBoundingClientRect().top ?? window.innerHeight] as const;
    const next = by === 0 ? rows.find(({ block: { id }, row }) => {
      const { top, bottom } = row.getBoundingClientRect();
      return id === block?.getAttribute('data-block') && top >= area[0] && bottom <= area[1];
    }) : rows[at + by];
    if (!next) return;
    event.preventDefault();
    this.#choose(next, shiftKey && by !== 0);
    bringIntoView(next.row);
  }
}
