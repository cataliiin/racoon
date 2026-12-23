import { autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completeAnyWord, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentService, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, highlightSpecialChars, keymap,
  lineNumbers, rectangularSelection,
} from '@codemirror/view';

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

const theme = EditorView.theme({
  '&': { color: 'var(--vscode-editor-foreground)', backgroundColor: 'var(--vscode-editor-background)', maxHeight: '60vh' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { font: 'var(--vscode-editor-font-size, 13px) / 1.5 var(--vscode-editor-font-family, monospace)' },
  '.cm-gutters': {
    color: 'var(--vscode-editorLineNumber-foreground)', backgroundColor: 'transparent', border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '5ch', paddingRight: '2ch' },
  '.cm-activeLine': { backgroundColor: 'var(--vscode-editor-lineHighlightBackground, transparent)' },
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

export interface CodeEditorOptions {
  readonly path: string;
  readonly label: string;
  readonly code: string;
  /** What the extension knows already; `code` when missing. */
  readonly saved?: string;
  readonly firstLine: number;
  /** Code seen on the page, for word suggestions. */
  readonly words: () => string;
  /** Called when the typing pauses. */
  readonly save: (code: string) => void;
  readonly color: (code: string) => void;
  readonly leave: () => void;
}

/** A small code editor inside the page. */
export class CodeEditor {
  readonly #view: EditorView;
  readonly #options: CodeEditorOptions;
  #saved: string;
  #saving: ReturnType<typeof setTimeout> | undefined;
  #coloring: ReturnType<typeof setTimeout> | undefined;

  constructor(options: CodeEditorOptions) {
    this.#options = options;
    this.#saved = options.saved ?? options.code;
    const unit = unitOf(options.code || options.words());
    this.#view = new EditorView({
      doc: options.code,
      extensions: [
        EditorView.cspNonce.of(nonce),
        lineNumbers({ formatNumber: (line) => String(line + options.firstLine - 1) }),
        highlightSpecialChars(), history(), drawSelection(), rectangularSelection(),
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
        EditorView.updateListener.of((update) => update.docChanged && this.#typed()),
        EditorView.domEventHandlers({
          blur: (_event, view) => {
            this.flush();
            setTimeout(() => view.hasFocus || closeCompletion(view), 20);
          },
        }),
      ],
    });
    options.color(options.code);
  }

  get dom(): HTMLElement {
    return this.#view.dom;
  }

  get code(): string {
    return this.#view.state.doc.toString();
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
    this.#view.dom.scrollIntoView({ block: 'nearest' });
  }

  /** Saves what was typed in the last moments. */
  flush(): void {
    clearTimeout(this.#saving);
    const { code } = this;
    if (code === this.#saved) return;
    this.#saved = code;
    this.#options.save(code);
  }

  /** Colors for a text that may have changed since they were asked for. */
  paint(code: string, lines: Lines): void {
    if (code !== this.code) return;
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
    this.#view.destroy();
  }

  #typed(): void {
    clearTimeout(this.#saving);
    this.#saving = setTimeout(() => this.flush(), SAVE_DELAY);
    clearTimeout(this.#coloring);
    this.#coloring = setTimeout(() => this.#options.color(this.code), COLOR_DELAY);
  }

  #words(context: Parameters<typeof completeAnyWord>[0]): ReturnType<typeof completeAnyWord> {
    const word = context.matchBefore(/[\p{L}\p{N}_$]+/u);
    if (!word && !context.explicit) return null;
    const known = new Set(this.code.match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu));
    const words = new Set(this.#options.words().match(/[\p{L}_$][\p{L}\p{N}_$]{2,}/gu));
    return {
      from: word?.from ?? context.pos,
      options: [...words].filter((label) => !known.has(label)).map((label) => ({ label, type: 'text' })),
      validFor: /^[\p{L}\p{N}_$]*$/u,
    };
  }
}
