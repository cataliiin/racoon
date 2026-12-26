import { autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completeAnyWord, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, invertedEffects, isolateHistory } from '@codemirror/commands';
import { bracketMatching, indentService, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import {
  Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, highlightSpecialChars, keymap,
  lineNumbers, rectangularSelection,
} from '@codemirror/view';
import { extendChoices, type FilePart } from '../../core/edits/extend.ts';
import {
  type OutsideChange, placesElsewhere, readWritten, replaceBlock, type Region, shiftRegion, widerRange, withChanges, type Written,
} from '../../core/edits/proposal.ts';
import type { Around, CodeVersion } from '../../shared/protocol.ts';
import { bringIntoView, button, h } from '../common/dom.ts';

const SAVE_DELAY = 300;
const COLOR_DELAY = 60;
const nonce = (document.currentScript as HTMLScriptElement | null)?.nonce ?? '';

type Lines = readonly (readonly (readonly [string, string])[])[];

const setColors = StateEffect.define<DecorationSet>();
/** The colors come from the extension, the same as in the diff; until then the old ones move along. */
const colors = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setColors)) return effect.value;
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** What the editor shows: the block, and maybe lines of the file around it. */
interface Zone {
  /** The block in the text being edited. */
  readonly region: Region;
  /** The same lines as they are in the file, and where the block is among them. */
  readonly original: readonly string[];
  readonly above: number;
  readonly count: number;
  /** The first line shown, counted from 1. */
  readonly top: number;
}

const setZone = StateEffect.define<Zone>();
/** Where the block is after all of it was replaced; Undo knows where it was before. */
const setRegion = StateEffect.define<Region>({
  map({ start, end }, changes) {
    const from = changes.mapPos(start, 1);
    return { start: from, end: Math.max(from, changes.mapPos(end, -1)) };
  },
});
const undoRegion = invertedEffects.of(({ effects, startState }) =>
  (effects.some((effect) => effect.is(setRegion)) ? [setRegion.of(startState.field(zoneField).region)] : []));
const zoneField = StateField.define<Zone>({
  create: () => ({ region: { start: 0, end: 0 }, original: [], above: 0, count: 0, top: 1 }),
  update(zone, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setZone)) return effect.value;
      if (effect.is(setRegion)) return { ...zone, region: effect.value };
    }
    if (!transaction.docChanged) return zone;
    const edits: { offset: number; length: number; text: string }[] = [];
    transaction.changes.iterChanges((from, to, _fromB, _toB, text) =>
      edits.push({ offset: from, length: to - from, text: text.toString() }));
    // Offsets are about the text before, so start from the end.
    return { ...zone, region: edits.reverse().reduce(shiftRegion, zone.region) };
  },
});

function isWide({ original, count }: Zone): boolean {
  return original.length > count;
}

/** Tells the user's version of the block from what they changed around it. */
function written(state: EditorState): Written {
  const zone = state.field(zoneField);
  const code = state.doc.toString();
  if (!isWide(zone)) return { code, lines: code.split('\n'), first: 0, outside: [] };
  // The last line break makes an empty last line count.
  return readWritten(
    `${zone.original.join('\n')}\n`, `${code}\n`, { start: zone.above, count: zone.count }, zone.region,
  );
}

const aroundLine = Decoration.line({ class: 'cm-around' });
const elsewhereLine = Decoration.line({ class: 'cm-around cm-elsewhere' });
/** Sets the lines around the block apart, and shows which of them the user changed. */
const surroundings = EditorView.decorations.compute([zoneField, 'doc'], (state) => {
  const zone = state.field(zoneField);
  if (!isWide(zone)) return Decoration.none;
  const { doc } = state;
  const mine = written(state);
  const changed = new Set(placesElsewhere({ start: zone.above, count: zone.count }, mine)
    .flatMap(({ start, count }) => Array.from({ length: count }, (_, index) => start + index + 1)));
  const first = Math.min(mine.first + 1, doc.lineAt(Math.min(zone.region.start, doc.length)).number);
  const last = Math.max(mine.first + mine.lines.length, doc.lineAt(Math.min(zone.region.end, doc.length)).number);
  const marks = [];
  for (let number = 1; number <= doc.lines; number++) {
    if (changed.has(number)) marks.push(elsewhereLine.range(doc.line(number).from));
    else if (number < first || number > last) marks.push(aroundLine.range(doc.line(number).from));
  }
  return Decoration.set(marks);
});

const theme = EditorView.theme({
  '&': { color: 'var(--vscode-editor-foreground)', backgroundColor: 'var(--vscode-editor-background)', maxHeight: 'min(60vh + var(--room, 0px), 75vh)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { font: 'var(--vscode-editor-font-size, 13px) / 1.5 var(--vscode-editor-font-family, monospace)' },
  '.cm-gutters': {
    // Long lines pass below the numbers when scrolled.
    color: 'var(--vscode-editorLineNumber-foreground)', backgroundColor: 'var(--vscode-editor-background)', border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '5ch', paddingRight: '2ch' },
  '.cm-activeLine': { backgroundColor: 'var(--vscode-editor-lineHighlightBackground, transparent)' },
  '.cm-around': { backgroundColor: 'color-mix(in srgb, var(--vscode-foreground) 7%, transparent)' },
  '.cm-elsewhere': {
    backgroundColor: 'var(--vscode-racoon-editBackground, #d1861620)',
    boxShadow: 'inset 3px 0 var(--vscode-charts-orange, #d18616)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--vscode-editorCursor-foreground)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'var(--vscode-editor-selectionBackground)',
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--vscode-editor-selectionHighlightBackground)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--vscode-editorBracketMatch-background)', outline: '1px solid var(--vscode-editorBracketMatch-border)',
  },
  '.cm-tooltip, .cm-panels': {
    color: 'var(--vscode-editorWidget-foreground)', backgroundColor: 'var(--vscode-editorWidget-background)',
    border: '1px solid var(--vscode-editorWidget-border, var(--line))',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    color: 'var(--vscode-list-activeSelectionForeground)', backgroundColor: 'var(--vscode-list-activeSelectionBackground)',
  },
  '.cm-panels input, .cm-panels button': { font: 'inherit' },
  '.cm-textfield': {
    color: 'var(--vscode-input-foreground)', backgroundColor: 'var(--vscode-input-background)',
    border: '1px solid var(--vscode-input-border, var(--line))',
  },
  '.cm-button': {
    color: 'var(--vscode-button-secondaryForeground)', background: 'var(--vscode-button-secondaryBackground)', border: 'none',
  },
});

/** The indentation the code already uses. */
function unitOf(code: string): string {
  if (/^\t/m.test(code)) return '\t';
  const widths = [...code.matchAll(/^( +)\S/gm)].map((match) => match[1]!.length);
  const steps = widths.map((width, index) => Math.abs(width - (widths[index - 1] ?? 0))).filter((step) => step > 1);
  return ' '.repeat(Math.min(8, ...(steps.length > 0 ? steps : [2])));
}

/** What Ctrl+/ puts in front of a line. */
function commentOf(path: string): { line?: string; block?: { open: string; close: string } } {
  const extension = path.split('.').at(-1)!.toLowerCase();
  if (/^(py|rb|sh|bash|ya?ml|toml|r|pl|ps1|dockerfile|makefile|ini|conf|env)$/.test(extension)) return { line: '#' };
  if (/^(sql|lua|hs)$/.test(extension)) return { line: '--' };
  if (/^(html?|xml|vue|svelte|md|svg)$/.test(extension)) return { block: { open: '<!--', close: '-->' } };
  if (extension === 'css') return { block: { open: '/*', close: '*/' } };
  return { line: '//' };
}

interface CodeEditorOptions {
  readonly path: string;
  readonly label: string;
  /** The block as it is in the file. */
  readonly original: string;
  /** The block before the change, when there is something to start from. */
  readonly old: string | null;
  readonly start: CodeVersion;
  /** What the extension knows already. */
  readonly saved: CodeVersion;
  readonly firstLine: number;
  /** Code seen on the page, for word suggestions. */
  readonly words: () => string;
  /** Called when the typing pauses. */
  readonly save: (version: CodeVersion) => void;
  /** Asks for the colors of the text, which holds so many lines of the file around the block. */
  readonly color: (text: string, above: number, below: number) => void;
  /** Asks for lines of the file around the block; the answer goes to `widen`. */
  readonly around: (above: number, below: number) => void;
  readonly leave: () => void;
}

function sameVersion(some: CodeVersion, other: CodeVersion): boolean {
  const text = ({ code, outside = [] }: CodeVersion) => JSON.stringify([code, outside]);
  return text(some) === text(other);
}

let editors = 0;

/** A small code editor inside the page. */
export class CodeEditor {
  readonly dom: HTMLElement;
  readonly #view: EditorView;
  /** Brings in more lines and takes them away; the page puts them next to the others. */
  readonly tools: HTMLElement;
  readonly #extend: HTMLButtonElement;
  readonly #collapse: HTMLButtonElement;
  readonly #elsewhere: HTMLButtonElement;
  readonly #menu = h('div', { class: 'choices', attributes: { role: 'menu', 'aria-label': 'Extend to' } });
  readonly #history = new Compartment();
  /** Something was changed in the lines around, even if it was undone since. */
  #changedAround = false;
  #parts: readonly FilePart[] = [];
  /** Buttons that start again from one of the two versions; null when there is only one. */
  readonly from: HTMLElement | null;
  /** Changes farther away in the file, not in sight here. */
  #far: readonly OutsideChange[];
  #version: string | undefined;
  /** Lines in the file; unknown until the first answer. */
  #total = 0;
  /** The file has changed since: its lines no longer go with the ones shown here. */
  #apart = false;
  /** How much taller the editor may be, for the lines that were brought in. */
  #room = 0;
  readonly #options: CodeEditorOptions;
  readonly #sources: (readonly [HTMLButtonElement, string])[] = [];
  #saved: CodeVersion;
  #saving: ReturnType<typeof setTimeout> | undefined;
  #coloring: ReturnType<typeof setTimeout> | undefined;

  constructor(options: CodeEditorOptions) {
    this.#options = options;
    this.#saved = options.saved;
    this.#version = options.start.version;
    this.#far = options.start.outside ?? [];
    const { code } = options.start;
    const original = options.original === '' ? [] : options.original.split('\n');
    const unit = unitOf(code || options.words());
    this.#view = new EditorView({
      doc: code,
      extensions: [
        EditorView.cspNonce.of(nonce),
        lineNumbers({ formatNumber: (line, state) => String(line + state.field(zoneField).top - 1) }),
        zoneField.init(() => ({
          region: { start: 0, end: code.length }, original, above: 0, count: original.length, top: options.firstLine,
        })),
        surroundings, undoRegion,
        highlightSpecialChars(), this.#history.of(history()), drawSelection(), rectangularSelection(),
        EditorState.allowMultipleSelections.of(true), EditorState.tabSize.of(4), indentUnit.of(unit),
        EditorState.languageData.of(() => [{ commentTokens: commentOf(options.path) }]),
        // Like the line above, one step further after an opening bracket.
        indentService.of((context, position) => {
          const { doc } = context.state;
          for (let from = position; from > 0; ) {
            const line = context.lineAt(from, -1);
            if (line.text.trim() !== '') {
              const indent = context.lineIndent(line.from, -1);
              return /[{([]\s*$/.test(line.text) ? indent + context.unit : indent;
            }
            from = Math.min(line.from, doc.length) - 1;
          }
          return 0;
        }),
        bracketMatching(), closeBrackets(), highlightActiveLine(), highlightSelectionMatches(), search({ top: true }),
        // Rebuilding the page takes the focus away for a moment; that is not leaving.
        autocompletion({ closeOnBlur: false, override: [completeAnyWord, (context) => this.#words(context)] }),
        colors, theme,
        EditorView.contentAttributes.of({ 'aria-label': options.label }),
        keymap.of([
          ...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap,
          { key: 'Escape', run: (view: EditorView) => {
            // The first one leaves the extra cursors, like in VS Code.
            if (view.state.selection.ranges.length > 1) return false;
            options.leave();
            return true;
          } },
          ...defaultKeymap, indentWithTab,
          // VS Code would handle the same key again, and Undo would come out as nothing.
        ].map((binding) => ({ ...binding, stopPropagation: true }))),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          this.#typed();
          this.#markSource();
        }),
        EditorView.domEventHandlers({
          blur: (_event, view) => {
            this.flush();
            setTimeout(() => view.hasFocus || closeCompletion(view), 20);
          },
        }),
      ],
    });
    const id = ++editors;
    this.#extend = button('Extend', () => {}, {
      key: `extend:${id}`, class: 'link menu', title: 'Brings in lines from around the block, to change them too. The agent only gets what you change.',
    });
    this.#extend.setAttribute('aria-haspopup', 'menu');
    this.#collapse = button('Collapse', () => this.#narrow(), {
      key: `collapse:${id}`, class: 'link', title: 'Leaves only the block here. What you changed around it is kept.',
    });
    this.#elsewhere = button('', () => this.#showElsewhere(), {
      key: `elsewhere:${id}`, class: 'link', title: 'Changes you made around the block, out of sight now. Click to see them.',
    });
    this.tools = h('div', { class: 'row extend' }, this.#elsewhere, this.#collapse, this.#extend);
    this.#createMenu();
    const { old, original: now } = options;
    const source = (name: string, code: string, title: string) => {
      const element = button(name, () => this.#startFrom(code), { key: `from-${name}:${id}`, class: 'view', pressed: false, title });
      this.#sources.push([element, code]);
      return element;
    };
    this.from = old === null || old === now ? null : h('div', { class: 'views from', attributes: { role: 'group', 'aria-label': 'Start from' } },
      h('span', { class: 'quiet' }, 'Start from'),
      source('Old code', old, 'Puts the code from before the change here. Undo brings back what you wrote.'),
      source('New code', now, 'Puts the code as it is in the file here. Undo brings back what you wrote.'));
    this.dom = h('div', { class: 'code-editor' }, this.#view.dom);
    this.#markSource();
    this.#offer();
    this.#color();
    // Tells how long the file is, so that the buttons know what they can offer.
    options.around(0, 0);
  }

  /** Replaces the block alone: the lines around it, and what was changed there, stay. */
  #startFrom(code: string): void {
    const { state } = this.#view;
    const zone = state.field(zoneField);
    const text = state.doc.toString();
    const { first, lines } = written(state);
    const place = isWide(zone)
      ? { first, count: lines.length }
      : { first: 0, count: text === '' ? 0 : state.doc.lines };
    const { offset, length, text: insert, region } = replaceBlock(text, place, code);
    this.#view.dispatch({
      changes: { from: offset, to: offset + length, insert },
      selection: { anchor: region.start },
      effects: setRegion.of(region),
      // A step of its own for Undo, apart from the typing around it.
      annotations: isolateHistory.of('full'),
    });
    this.#view.focus();
  }

  /** Shows which version is here, for as long as nothing is changed in it. */
  #markSource(): void {
    if (this.#sources.length === 0) return;
    const { code } = this;
    for (const [element, source] of this.#sources) element.setAttribute('aria-pressed', String(source === code));
  }

  /** The user's version of the block alone. */
  get code(): string {
    return written(this.#view.state).code;
  }

  /** All of the user's version. */
  get version(): CodeVersion {
    const zone = this.#view.state.field(zoneField);
    const { code, outside } = written(this.#view.state);
    if (!isWide(zone) && this.#far.length === 0) return { code };
    return {
      code,
      outside: [...outside.map((change) => ({ ...change, line: change.line + zone.top - 1 })), ...this.#far]
        .sort((a, b) => a.line - b.line),
      ...(this.#version !== undefined && { version: this.#version }),
    };
  }

  #below({ original, above, count }: Zone): number {
    return original.length - above - count;
  }

  #ask(side: 'above' | 'below', lines: number): void {
    const zone = this.#view.state.field(zoneField);
    const block = zone.top + zone.above;
    const end = zone.top + zone.original.length - 1;
    // What was changed there before has to come along whole.
    if (side === 'above') {
      const [from] = widerRange(Math.max(1, zone.top - lines), zone.top - 1, this.#far);
      this.#options.around(block - from, this.#below(zone));
    } else {
      const [, to] = widerRange(end + 1, Math.min(this.#total, end + lines), this.#far);
      this.#options.around(zone.above, to - (block + zone.count - 1));
    }
  }

  /** Takes in the lines that were asked for. */
  widen(around: Around | null): void {
    const { state } = this.#view;
    const zone = state.field(zoneField);
    const pinned = isWide(zone) || this.#far.length > 0;
    if (!around || (pinned && around.version !== this.#version)) {
      this.#apart = true;
      this.#offer();
      return;
    }
    this.#version = around.version;
    this.#total = around.total;
    this.#parts = around.parts;
    const newAbove = around.above.slice(0, Math.max(0, around.above.length - zone.above));
    const newBelow = around.below.slice(this.#below(zone));
    const top = around.first - zone.above - newAbove.length;
    const before = withChanges(newAbove, top, newAbove.length > 0 ? this.#far : []);
    const end = around.first + zone.count + this.#below(zone);
    const after = withChanges(newBelow, end, newBelow.length > 0 ? this.#far : []);
    if (newAbove.length > 0) this.#far = before.left;
    if (newBelow.length > 0) this.#far = after.left;
    const head = before.lines.map((line) => `${line}\n`).join('');
    const tail = after.lines.map((line) => `\n${line}`).join('');
    const shift = head.length;
    const { selection, doc } = state;
    const place = this.dom.getBoundingClientRect().top;
    this.#view.dispatch({
      changes: [{ from: 0, insert: head }, { from: doc.length, insert: tail }],
      selection: EditorSelection.create(
        selection.ranges.map(({ anchor, head: to }) => EditorSelection.range(anchor + shift, to + shift)), selection.mainIndex,
      ),
      effects: [
        setZone.of({
          region: { start: zone.region.start + shift, end: zone.region.end + shift },
          original: [...newAbove, ...zone.original, ...newBelow],
          above: zone.above + newAbove.length, count: zone.count, top,
        }),
      ],
      // Undo is about what the user typed.
      annotations: Transaction.addToHistory.of(false),
    });
    this.#offer();
    if (!head && !tail) return;
    this.#color();
    this.#room += (before.lines.length + after.lines.length) * this.#view.defaultLineHeight;
    this.dom.style.setProperty('--room', `${this.#room}px`);
    this.#hold(place, tail ? 'below' : 'above');
  }

  /** Keeps the page where it was while the editor grows, with the new lines in sight inside it. */
  #hold(place: number, side: 'above' | 'below', frames = 2): void {
    const { scrollDOM } = this.#view;
    // The new lines are read from their beginning.
    scrollDOM.scrollLeft = 0;
    scrollDOM.scrollTop = side === 'above' ? 0 : scrollDOM.scrollHeight;
    window.scrollBy(0, this.dom.getBoundingClientRect().top - place);
    if (side === 'below') {
      // Only as far as it takes to see the new lines and what to do with them.
      const row = (this.dom.nextElementSibling ?? this.dom).getBoundingClientRect();
      const limit = document.querySelector('footer')?.getBoundingClientRect().top ?? window.innerHeight;
      window.scrollBy(0, Math.max(0, row.bottom + 8 - limit));
    }
    // The editor and the browser measure again after the change, and move things on their own.
    if (frames > 0) requestAnimationFrame(() => this.#hold(place, side, frames - 1));
  }

  /** Offers what is left of the file, and the way back. */
  #offer(): void {
    const zone = this.#view.state.field(zoneField);
    const focused = document.activeElement;
    const isLeft = zone.top > 1 || zone.top + zone.original.length - 1 < this.#total;
    this.#extend.disabled = this.#total === 0;
    this.#extend.hidden = this.#apart || (this.#total > 0 && !isLeft);
    this.#collapse.hidden = !isWide(zone);
    const count = this.#far.length;
    this.#elsewhere.hidden = this.#apart || count === 0;
    this.#elsewhere.textContent = `+${count} ${count === 1 ? 'change' : 'changes'} elsewhere`;
    if (focused instanceof HTMLButtonElement && focused.hidden && this.tools.contains(focused)) this.#view.focus();
  }

  #fillMenu(): void {
    const { top, original } = this.#view.state.field(zoneField);
    const offered = extendChoices(this.#parts, { first: top, last: top + original.length - 1, total: this.#total });
    this.#menu.replaceChildren(...(['above', 'below'] as const).filter((side) => offered[side].length > 0).map((side) =>
      h('div', { class: 'group', attributes: { role: 'group', 'aria-label': side === 'above' ? 'Above' : 'Below' } },
        h('div', { class: 'quiet', attributes: { 'aria-hidden': 'true' } }, side === 'above' ? '↑ Above' : '↓ Below'),
        ...offered[side].map(({ label, lines, of }) => {
          const count = of ? `${lines} of ${of} lines` : `${lines} ${lines === 1 ? 'line' : 'lines'}`;
          return h('button', {
            class: 'choice', attributes: { type: 'button', role: 'menuitem' },
            onClick: () => {
              this.#menu.hidePopover();
              this.#extend.focus({ preventScroll: true });
              this.#ask(side, lines);
            },
          }, h('span', {}, label), label !== count && h('span', { class: 'quiet' }, count));
        }))));
  }

  #createMenu(): void {
    const menu = this.#menu;
    const place = () => {
      const { right, bottom } = this.#extend.getBoundingClientRect();
      menu.style.right = `${Math.max(8, document.documentElement.clientWidth - right)}px`;
      menu.style.top = `${Math.max(8, Math.min(bottom + 4, window.innerHeight - 8 - menu.offsetHeight))}px`;
    };
    menu.popover = 'auto';
    // Apart from the page, which is built again when a draft is saved and would close it.
    document.body.append(menu);
    this.#extend.popoverTargetElement = menu;
    menu.addEventListener('beforetoggle', (event) => {
      if (event.newState !== 'open') return;
      this.#fillMenu();
      place();
    });
    menu.addEventListener('toggle', (event) => {
      if (event.newState !== 'open') {
        window.removeEventListener('scroll', place);
        window.removeEventListener('resize', place);
        return;
      }
      place();
      menu.querySelector('button')?.focus({ preventScroll: true });
      window.addEventListener('scroll', place);
      window.addEventListener('resize', place);
    });
    menu.addEventListener('keydown', (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      const items = [...menu.querySelectorAll('button')];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items.at((index + step) % items.length)?.focus();
    });
  }

  /** Leaves only the block in sight. What was changed around it is kept, and comes back with its lines. */
  #narrow(): void {
    const { state } = this.#view;
    const zone = state.field(zoneField);
    if (!isWide(zone)) return;
    const { code, lines, first, outside } = written(state);
    const from = lines.length === 0 ? 0 : state.doc.line(first + 1).from;
    const place = this.dom.getBoundingClientRect().top;
    this.#far = [...outside.map((change) => ({ ...change, line: change.line + zone.top - 1 })), ...this.#far]
      .sort((a, b) => a.line - b.line);
    this.#view.dispatch({
      changes: lines.length === 0 ? { from: 0, to: state.doc.length }
        : [{ from: 0, to: from }, { from: from + code.length, to: state.doc.length }],
      effects: setZone.of({
        region: { start: 0, end: code.length },
        original: zone.original.slice(zone.above, zone.above + zone.count),
        above: 0, count: zone.count, top: zone.top + zone.above,
      }),
      annotations: Transaction.addToHistory.of(false),
    });
    if (this.#changedAround) {
      // Undoing a change in lines that are gone would put them into the block.
      this.#view.dispatch({ effects: this.#history.reconfigure([]) });
      this.#view.dispatch({ effects: this.#history.reconfigure(history()) });
      this.#changedAround = false;
    }
    this.#room = 0;
    this.dom.style.removeProperty('--room');
    this.#color();
    this.#view.focus();
    this.#offer();
    this.#hold(place, 'above');
  }

  /** Brings in the lines around as far as the changes that are out of sight. */
  #showElsewhere(): void {
    const zone = this.#view.state.field(zoneField);
    const block = zone.top + zone.above;
    const last = block + zone.count - 1;
    const above = Math.min(zone.top, ...this.#far.filter(({ line }) => line < zone.top).map(({ line }) => Math.max(1, line - 1)));
    const below = Math.max(last + this.#below(zone), ...this.#far.filter(({ line }) => line >= zone.top)
      .map(({ line, removed }) => Math.min(this.#total, line + removed.length)));
    this.#options.around(block - above, below - last);
  }

  #color(): void {
    const zone = this.#view.state.field(zoneField);
    this.#options.color(this.#view.state.doc.toString(), zone.above, this.#below(zone));
  }

  get focused(): boolean {
    return this.#view.hasFocus;
  }

  get scroll(): readonly [number, number] {
    return [this.#view.scrollDOM.scrollLeft, this.#view.scrollDOM.scrollTop];
  }

  /** After the page was rebuilt around it. */
  settle([left, top]: readonly [number, number], focus: boolean): void {
    this.#view.requestMeasure();
    this.#view.scrollDOM.scrollLeft = left;
    this.#view.scrollDOM.scrollTop = top;
    if (focus) this.#view.contentDOM.focus({ preventScroll: true });
  }

  focus(): void {
    this.#view.focus();
    bringIntoView(this.#view.dom);
  }

  /** Saves what was typed in the last moments. */
  flush(): void {
    clearTimeout(this.#saving);
    const { version } = this;
    if (sameVersion(version, this.#saved)) return;
    this.#saved = version;
    this.#options.save(version);
  }

  /** Colors for a text that may have changed since they were asked for. */
  paint(code: string, lines: Lines): void {
    if (code !== this.#view.state.doc.toString()) return;
    const marks = [];
    let position = 0;
    for (const [index, text] of code.split('\n').entries()) {
      let at = position;
      const pieces = lines[index] ?? [];
      if (pieces.map(([piece]) => piece).join('') === text) {
        for (const [piece, style] of pieces) {
          if (style && piece) marks.push(Decoration.mark({ class: `t-${style}` }).range(at, at + piece.length));
          at += piece.length;
        }
      }
      position += text.length + 1;
    }
    this.#view.dispatch({ effects: setColors.of(Decoration.set(marks)) });
  }

  destroy(): void {
    clearTimeout(this.#saving);
    clearTimeout(this.#coloring);
    // An open one also stops following the page.
    if (this.#menu.matches(':popover-open')) this.#menu.hidePopover();
    this.#menu.remove();
    this.#view.destroy();
  }

  #typed(): void {
    this.#changedAround ||= written(this.#view.state).outside.length > 0;
    clearTimeout(this.#saving);
    this.#saving = setTimeout(() => this.flush(), SAVE_DELAY);
    clearTimeout(this.#coloring);
    this.#coloring = setTimeout(() => this.#color(), COLOR_DELAY);
  }

  #words(context: Parameters<typeof completeAnyWord>[0]): ReturnType<typeof completeAnyWord> {
    const word = context.matchBefore(/[\p{L}\p{N}_$]+/u);
    if (!word && !context.explicit) return null;
    const known = new Set(this.#view.state.doc.toString().match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu));
    const words = new Set(this.#options.words().match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu));
    return {
      from: word?.from ?? context.pos,
      options: [...words].filter((label) => !known.has(label)).map((label) => ({ label, type: 'text' })),
      validFor: /^[\p{L}\p{N}_$]*$/u,
    };
  }
}
