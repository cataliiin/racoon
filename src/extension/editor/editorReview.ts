import path from 'node:path';
import * as vscode from 'vscode';
import { isOnePiece } from '../../core/blocks/onePiece.ts';
import { pathKey } from '../../core/util/pathKey.ts';
import { plural } from '../../core/util/plural.ts';
import { changedPart, firstRow, type PlacedBlock, placeBlocks, removedRuns } from '../../core/edits/placeBlocks.ts';
import type { Block, BlockStatus, FileChange, LineRange, Snapshot } from '../../core/types.ts';
import { readBlob } from '../../git/snapshot.ts';
import type { ReviewSession } from '../../session/session.ts';
import type { Shortcuts } from '../shortcuts.ts';
import { filesNextTo, filterView, listedPaths } from '../../session/view/files.ts';
import { newsAbout, newsText, partOf, pieceWords, restHidden, revertWords, sentence, titleCase, titleOf } from '../../session/view/words.ts';

const BASE_SCHEME = 'racoon-base';
/** Lines after which a block gets actions at its end too. */
const LONG = 20;

export const STATUS: Record<BlockStatus, { text: string; icon: string; color: string }> = {
  needs_review: { text: 'To review', icon: 'circle-filled', color: 'charts.yellow' },
  draft: { text: 'Draft', icon: 'edit', color: 'charts.blue' },
  sent: { text: 'Sent', icon: 'comment', color: 'charts.purple' },
  ok: { text: 'Ok', icon: 'pass', color: 'charts.green' },
};

/** The user's own version of a block, while it is being written. */
interface Writing {
  readonly blockId: string;
  readonly document: vscode.TextDocument;
  /** The lines it takes now. */
  readonly range: vscode.Range;
}

/** True when the file can be read in the editor; the rest is shown in the panel. */
export function fitsEditor(file: FileChange | undefined): boolean {
  return file !== undefined && file.readable && file.status !== 'deleted';
}

/** The user wants Next and Previous to stop at blocks that are OK too. */
export function stopsAtOk(): boolean {
  return vscode.workspace.getConfiguration('racoon').get('navigateOkBlocks') === true;
}

function isStop(session: ReviewSession, block: Block): boolean {
  const file = session.findFile(block.path);
  return file !== undefined && session.stopsIn(file, stopsAtOk()).includes(block);
}

export function noMore(what: 'block' | 'file', by: 1 | -1): string {
  if (stopsAtOk()) return `This is the ${by === 1 ? 'last' : 'first'} ${what}.`;
  return `No ${what} to review ${by === 1 ? 'after' : 'before'} this one.`;
}

/** Shows the review inside normal editors: highlights, actions and old code. */
export class EditorReview {
  readonly #session: () => ReviewSession | null;
  readonly #lensesChanged = new vscode.EventEmitter<void>();
  /** The line on the left, along the whole block. VS Code has no room for it before the text, so it is thin enough to stay clear of the first letter. */
  readonly #barStyles: Record<BlockStatus, vscode.TextEditorDecorationType>;
  /** Only for the lines that changed, and not in new and rewritten files. */
  readonly #blockStyles: Record<BlockStatus, vscode.TextEditorDecorationType>;
  readonly #addedStyle: vscode.TextEditorDecorationType;
  readonly #removedStyles: Record<BlockStatus, vscode.TextEditorDecorationType>;
  readonly #disposables: vscode.Disposable[];
  readonly #reading: (block: Block | null, file: FileChange) => void;
  /** Together they are the bar under the editor: previous, position, next, send. */
  readonly #bar: Record<'previous' | 'position' | 'next' | 'send', vscode.StatusBarItem>;
  /** The block being rewritten, which has its own look and actions. */
  #writing: Writing | null = null;
  /** Blocks are shown in every changed file, not only in those opened from Racoon. */
  #everywhere = false;
  /** Files opened from Racoon, as long as they have a tab. */
  readonly #opened = new Set<string>();
  readonly #opening = new Set<string>();
  readonly #marksChanged = new vscode.EventEmitter<void>();
  /** Fires when the blocks of a file start or stop being shown. */
  readonly onMarksChange = this.#marksChanged.event;
  /** The block gone to last, until the cursor leaves it: a deletion shares its line with what follows. */
  #reached: string | null = null;
  #places = new WeakMap<vscode.TextDocument, { version: number; snapshot: Snapshot; placed: PlacedBlock[] }>();

  constructor(
    session: () => ReviewSession | null,
    /** Called with the block at the cursor, or none when it is between blocks. */
    reading: (block: Block | null, file: FileChange) => void,
    shortcuts: Shortcuts,
  ) {
    this.#session = session;
    this.#reading = reading;
    const bar = (status: BlockStatus) => vscode.window.createTextEditorDecorationType({
      isWholeLine: true, borderStyle: 'solid', borderWidth: '0 0 0 2px', borderColor: new vscode.ThemeColor(STATUS[status].color),
    });
    this.#barStyles = { needs_review: bar('needs_review'), draft: bar('draft'), sent: bar('sent'), ok: bar('ok') };
    const block = (status: BlockStatus) => vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      overviewRulerColor: new vscode.ThemeColor(STATUS[status].color),
      overviewRulerLane: vscode.OverviewRulerLane.Center,
      // What is done stays quiet.
      ...(status !== 'ok' && { backgroundColor: new vscode.ThemeColor('racoon.blockBackground') }),
    });
    this.#blockStyles = {
      needs_review: block('needs_review'), draft: block('draft'), sent: block('sent'), ok: block('ok'),
    };
    this.#addedStyle = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
    });
    // The line with this mark did not change, so only the ruler shows the color of the block.
    const removed = (status: BlockStatus) => vscode.window.createTextEditorDecorationType({
      overviewRulerColor: new vscode.ThemeColor(STATUS[status].color), overviewRulerLane: vscode.OverviewRulerLane.Center,
    });
    this.#removedStyles = {
      needs_review: removed('needs_review'), draft: removed('draft'), sent: removed('sent'), ok: removed('ok'),
    };
    const item = (id: string, name: string, priority: number, command: string, text = '') => {
      const created = vscode.window.createStatusBarItem(`racoon.${id}`, vscode.StatusBarAlignment.Left, priority);
      Object.assign(created, {
        name: `Racoon: ${name}`, command, text,
        accessibilityInformation: text ? { label: name } : undefined,
      });
      return created;
    };
    this.#bar = {
      previous: item('previous', 'Previous Block', 104, 'racoon.previousBlock', '$(arrow-up)'),
      position: item('position', 'Position in Review', 103, 'racoon.goToBlock'),
      next: item('next', 'Next Block', 102, 'racoon.nextBlock', '$(arrow-down)'),
      send: item('send', 'Review and Send', 101, 'racoon.recap'),
    };
    const showKeys = () => {
      this.#bar.previous.tooltip = shortcuts.tip('Previous block', 'previous');
      this.#bar.next.tooltip = shortcuts.tip('Next block', 'next');
    };
    showKeys();
    const readSetting = () => {
      this.#everywhere = vscode.workspace.getConfiguration('racoon').get('blocksInEditors') === 'always';
    };
    readSetting();
    this.#disposables = [
      this.#marksChanged,
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration('racoon.blocksInEditors')) return;
        readSetting();
        this.#marked();
      }),
      vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
        if (closed.length > 0 && this.#opened.size > 0) this.#forgetClosed();
      }),
      shortcuts.onChange(showKeys),
      ...Object.values(this.#bar),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
        if (textEditor !== vscode.window.activeTextEditor) return;
        if (!this.#blocksAt(textEditor.document, textEditor.selection.active.line).some(({ block }) => block.id === this.#reached)) this.#reached = null;
        this.#updateStatus();
      }),
      this.#lensesChanged,
      ...Object.values(this.#barStyles),
      ...Object.values(this.#blockStyles),
      this.#addedStyle,
      ...Object.values(this.#removedStyles),
      vscode.languages.registerCodeLensProvider({ scheme: 'file' }, {
        onDidChangeCodeLenses: this.#lensesChanged.event,
        provideCodeLenses: (document) => this.#lenses(document),
      }),
      vscode.workspace.registerTextDocumentContentProvider(BASE_SCHEME, {
        provideTextDocumentContent: async (uri) => {
          const session = this.#session();
          return (session && (await readBlob(session.repository.root, uri.query))) ?? '';
        },
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.update()),
      vscode.window.onDidChangeActiveTextEditor(() => this.#updateContext()),
      vscode.workspace.onDidChangeTextDocument(({ document }) => {
        if (this.fileOf(document.uri)) this.update();
      }),
    ];
  }

  dispose(): void {
    for (const item of this.#disposables) item.dispose();
  }

  // --- Finding blocks ---

  uriOf(file: string): vscode.Uri {
    return vscode.Uri.file(path.join(this.#session()!.repository.root, file));
  }

  #nameOf(uri: vscode.Uri): string | undefined {
    const session = this.#session();
    if (!session || uri.scheme !== 'file') return undefined;
    return path.relative(session.repository.root, uri.fsPath).split(path.sep).join('/');
  }

  fileOf(uri: vscode.Uri): FileChange | undefined {
    const session = this.#session();
    const name = this.#nameOf(uri);
    if (!session || name === undefined) return undefined;
    const exact = session.findFile(name);
    if (exact) return exact;
    const key = pathKey(name, process.platform);
    return session.snapshot.files.find((file) => pathKey(file.path, process.platform) === key);
  }

  // --- Where blocks are shown ---

  /** False in files the user opened to work in, when they do not want to see blocks there. */
  isMarked(uri: vscode.Uri): boolean {
    return this.#everywhere || this.#opened.has(uri.toString()) ||
      this.#writing?.document.uri.toString() === uri.toString();
  }

  /** The file, when its blocks are shown. */
  #markedFile(uri: vscode.Uri): FileChange | undefined {
    return this.isMarked(uri) ? this.fileOf(uri) : undefined;
  }

  /** Shows the blocks of a file that is about to be opened from Racoon. */
  mark(uri: vscode.Uri): void {
    const known = this.isMarked(uri);
    this.#opened.add(uri.toString());
    if (!known) this.#marked();
  }

  #marked(): void {
    this.update();
    this.#marksChanged.fire();
  }

  #forgetClosed(): void {
    const open = new Set(vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).map(({ input }) =>
      input instanceof vscode.TabInputText ? input.uri.toString()
      : input instanceof vscode.TabInputTextDiff ? input.modified.toString() : ''));
    let changed = false;
    // A file being opened right now may not have its tab yet, but it is not among the closed ones.
    for (const uri of this.#opened) if (!open.has(uri) && !this.#opening.has(uri)) changed = this.#opened.delete(uri) || changed;
    if (changed && !this.#everywhere) this.#marked();
  }

  /** Hides the blocks when they are in sight, and shows them everywhere otherwise. True when shown. */
  async toggleMarks(): Promise<boolean> {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const show = !(uri && this.fileOf(uri) ? this.isMarked(uri) : this.#everywhere);
    if (!show) this.#opened.clear();
    if (show === this.#everywhere) this.#marked();
    else {
      const settings = vscode.workspace.getConfiguration('racoon');
      const inWorkspace = settings.inspect('blocksInEditors')?.workspaceValue !== undefined;
      await settings.update('blocksInEditors', show ? 'always' : 'fromRacoon',
        inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
    }
    return show;
  }

  /** The blocks as they are in the document now, unsaved edits included. */
  placed(document: vscode.TextDocument): PlacedBlock[] {
    const file = this.fileOf(document.uri);
    const session = this.#session();
    if (!file || !session) return [];
    const known = this.#places.get(document);
    if (known?.version === document.version && known.snapshot === session.snapshot) return known.placed;
    const placed = placeBlocks(file.blocks, document.getText().split('\n'));
    this.#places.set(document, { version: document.version, snapshot: session.snapshot, placed });
    return placed;
  }

  /** Where the changes of a block are in an open document. The lines around them are not counted. */
  rangeOf(block: Block): vscode.Range | null {
    const target = this.uriOf(block.path).toString();
    const document = vscode.workspace.textDocuments.find((open) => open.uri.toString() === target);
    if (!document) return this.savedRangeOf(block);
    const found = this.placed(document).find((item) => item.block.id === block.id);
    return found ? this.#changedRange(document, found) : null;
  }

  /** Where the changes of a block are in the file on disk. */
  savedRangeOf(block: Block): vscode.Range {
    const { start, count } = changedPart({ block, start: Math.max(firstRow(block), 0), count: block.newCount });
    return new vscode.Range(start, 0, start + Math.max(count - 1, 0), 0);
  }

  /**
   * Where a comment about a whole block is: under its last row. VS Code colors all the rows of a longer
   * range, but the line on the left tells already which ones they are. Null while unsaved edits hide the block.
   */
  endOf(block: Block): vscode.Range | null {
    const target = this.uriOf(block.path).toString();
    const document = vscode.workspace.textDocuments.find((open) => open.uri.toString() === target);
    if (!document) return this.savedEndOf(block);
    const item = this.placed(document).find((other) => other.block.id === block.id);
    if (!item) return null;
    const row = Math.min(item.start + Math.max(item.count - 1, 0), document.lineCount - 1);
    return new vscode.Range(row, 0, row, 0);
  }

  /** The same in the file on disk. */
  savedEndOf(block: Block): vscode.Range {
    const row = Math.max(firstRow(block), 0) + Math.max(block.newCount - 1, 0);
    return new vscode.Range(row, 0, row, 0);
  }

  #changedRange(document: vscode.TextDocument, item: PlacedBlock): vscode.Range {
    const { start, count } = changedPart(item);
    // After a deletion at the end of the file there may be no line.
    const first = Math.min(start, document.lineCount - 1);
    return new vscode.Range(first, 0, first + Math.max(count - 1, 0), 0);
  }

  /** The lines that can be commented on: all those of a changed file, except in the blocks that are not open. */
  commentable(document: vscode.TextDocument, isOpen: (block: Block) => boolean): vscode.Range[] {
    const placed = this.placed(document);
    const rows = (open: boolean) => new Set(placed.filter(({ block }) => isOpen(block) === open)
      .flatMap(({ start, count }) => Array.from({ length: count }, (_, index) => start + index)));
    const [open, closed] = [rows(true), rows(false)];
    const ranges: vscode.Range[] = [];
    for (let first = 0; first < document.lineCount;) {
      let end = first;
      while (end < document.lineCount && (open.has(end) || !closed.has(end))) end++;
      if (end > first) ranges.push(new vscode.Range(first, 0, end - 1, 0));
      first = end + 1;
    }
    return ranges;
  }

  /** What some rows are in the review: lines of the block that has most of them, or lines that did not change. */
  linesAt(document: vscode.TextDocument, first: number, last: number): { block: Block; first: number; lines: LineRange } | null {
    let best: ReturnType<EditorReview['linesAt']> = null;
    for (const { block, start, count } of this.placed(document)) {
      const from = Math.max(first, start);
      const length = Math.min(last, start + count - 1) - from + 1;
      if (length > (best?.lines.count ?? 0)) best = { block, first: from, lines: { side: 'new', start: block.newStart + from - start, count: length } };
    }
    return best;
  }

  /** Where commented lines are in the document; null while unsaved edits hide it. Deleted ones are where they were. */
  rangeOfLines(file: string, block: Block | undefined, { side, start, count }: LineRange): vscode.Range | null {
    const target = this.uriOf(file).toString();
    const document = vscode.workspace.textDocuments.find((open) => open.uri.toString() === target);
    if (!block) return document?.isDirty ? null : new vscode.Range(start - 1, 0, start + count - 2, 0);
    const item = document ? this.placed(document).find((other) => other.block.id === block.id) : { start: firstRow(block), count: block.newCount };
    if (!item) return null;
    if (side === 'new') {
      const row = item.start + start - block.newStart;
      return new vscode.Range(row, 0, row + count - 1, 0);
    }
    const index = block.lines.findIndex(({ kind, oldNo }) => kind === 'removed' && oldNo === start);
    const offset = block.lines.slice(0, index).filter(({ kind }) => kind !== 'removed').length;
    const row = item.start + Math.min(offset, Math.max(item.count - 1, 0));
    return new vscode.Range(row, 0, row, 0);
  }

  #blocksAt(document: vscode.TextDocument, line: number): PlacedBlock[] {
    return this.placed(document).filter(({ start, count }) => line >= start && line < start + Math.max(count, 1));
  }

  blockAt(document: vscode.TextDocument, line: number): Block | undefined {
    const found = this.#blocksAt(document, line);
    return (found.find(({ block }) => block.id === this.#reached) ?? found.find(({ count }) => count > 0) ?? found[0])?.block;
  }

  /** From now on, a line that this block shares with another one is about this one. */
  reach(block: Block): void {
    this.#reached = block.id;
  }

  /** The block a command is about: the one it was given, or the one at the cursor. */
  target(argument: unknown): Block | undefined {
    if (typeof argument === 'string') return this.#session()?.findBlock(argument);
    const editor = vscode.window.activeTextEditor;
    return editor && this.isMarked(editor.document.uri) ? this.blockAt(editor.document, editor.selection.active.line) : undefined;
  }

  // --- Moving around ---

  /** Opens a file with its blocks shown. */
  async show<T>(uri: vscode.Uri, open: () => Thenable<T>): Promise<T> {
    const key = uri.toString();
    this.#opening.add(key);
    this.mark(uri);
    try {
      return await open();
    } finally {
      this.#opening.delete(key);
    }
  }

  async open(block: Block, viewColumn = vscode.ViewColumn.Active, lines: vscode.Range | null = null): Promise<vscode.TextEditor> {
    const uri = this.uriOf(block.path);
    const active = vscode.window.activeTextEditor;
    // Reading may go on in a comparison; a new tab would leave it.
    const editor =
      active?.document.uri.toString() === uri.toString()
        ? active
        : await this.show(uri, () => vscode.window.showTextDocument(uri, { viewColumn, preview: true }));
    this.mark(uri);
    const range = lines ?? this.rangeOf(block);
    if (!range) return editor;
    this.reach(block);
    editor.selection = new vscode.Selection(range.start, range.start);
    editor.revealRange((!lines && this.#withActions(editor, block, range)) || range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    return editor;
  }

  /** The changes of a block together with its start, where the actions are; null when they are too far apart to be seen at once. */
  #withActions({ document, visibleRanges }: vscode.TextEditor, block: Block, { start, end }: vscode.Range): vscode.Range | null {
    const item = this.placed(document).find((placed) => placed.block.id === block.id);
    const room = visibleRanges.reduce((sum, seen) => sum + seen.end.line - seen.start.line, 0) - 2;
    if (!item || start.line - item.start > room) return null;
    return new vscode.Range(item.start, 0, Math.min(end.line, item.start + room), 0);
  }

  /** The row that has the actions of each block right above it: its first one. */
  #actionRows(document: vscode.TextDocument): Map<string, number> {
    const placed = this.placed(document);
    return new Map(placed.map((item) => {
      // Deleted code has no rows, so its actions are above what follows: two blocks must not share them.
      const isShared = item.count > 0 && placed.some((other) => other !== item && other.count === 0 && other.start === item.start);
      return [item.block.id, isShared ? this.#changedRange(document, item).start.line : Math.min(item.start, document.lineCount - 1)];
    }));
  }

  /** Goes to the first block of the file before or after this one. */
  async stepFile(by: 1 | -1): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const target = editor && this.#fileNextTo(editor.document.uri, by)?.[0];
    if (target) await this.open(target);
    else void vscode.window.setStatusBarMessage(noMore('file', by), 3000);
  }

  #fileNextTo(uri: vscode.Uri, by: 1 | -1): Block[] | undefined {
    const session = this.#session();
    if (!session) return undefined;
    return filesNextTo(session, this.fileOf(uri)?.path ?? null, by)
      .map((name) => session.findFile(name))
      .filter((file) => file !== undefined)
      .filter((file) => fitsEditor(file))
      .map((file) => file.blocks.filter((block) => block.kind === 'code' && isStop(session, block)))
      .find((blocks) => blocks.length > 0);
  }

  /** Goes to the block before or after the cursor, continuing in the next file. */
  async step(by: 1 | -1, from?: unknown): Promise<void> {
    const session = this.#session();
    const editor = vscode.window.activeTextEditor;
    if (!session || !editor) return;
    const placed = this.placed(editor.document);
    // The arrows above a block are about that block, wherever the cursor is.
    const line = editor.selection.active.line;
    const indexOf = (id: unknown) => placed.findIndex(({ block }) => block.id === id);
    const here = indexOf(from) >= 0 ? indexOf(from) : indexOf(this.blockAt(editor.document, line)?.id);
    const isNext = ({ block, start, count }: PlacedBlock, index: number) => isStop(session, block) &&
      (here >= 0 ? (by === 1 ? index > here : index < here) : by === 1 ? start > line : start + Math.max(count, 1) <= line);
    const next = by === 1 ? placed.find(isNext) : placed.findLast(isNext);
    if (next) {
      await this.open(next.block);
      return;
    }
    const blocks = this.#fileNextTo(editor.document.uri, by);
    const target = by === 1 ? blocks?.[0] : blocks?.at(-1);
    if (target) await this.open(target);
    else void vscode.window.setStatusBarMessage(noMore('block', by), 3000);
  }

  /** Shows what changed in a file that is not reviewed. */
  async showChanges(file: FileChange): Promise<void> {
    if (!file.readable && file.status !== 'deleted') {
      await vscode.commands.executeCommand('vscode.open', this.uriOf(file.path));
      return;
    }
    const old = vscode.Uri.from({ scheme: BASE_SCHEME, path: `/${file.oldPath ?? file.path}`, query: file.oldBlob });
    // Without a blob to read, the text is empty.
    const now = file.status === 'deleted' ? old.with({ query: '' }) : this.uriOf(file.path);
    await vscode.commands.executeCommand(
      'vscode.diff', old, now, `${path.posix.basename(file.path)} (Old ↔ Current)`, { preview: true },
    );
  }

  /** The whole file next to its old version, at the given block. */
  async compare(block: Block): Promise<void> {
    const file = this.#session()?.findFile(block.path);
    if (!file || file.status === 'added') return;
    const name = file.oldPath ?? file.path;
    const before = vscode.Uri.from({ scheme: BASE_SCHEME, path: `/${name}`, query: file.oldBlob });
    const range = this.rangeOf(block);
    await vscode.commands.executeCommand(
      'vscode.diff', before, this.uriOf(file.path), `${path.posix.basename(file.path)} (Old ↔ Current)`,
      { preview: true, ...(range && { selection: new vscode.Range(range.start, range.start) }) },
    );
  }

  setWriting(writing: Writing | null): void {
    if (this.#writing === null && writing === null) return;
    this.#writing = writing;
    this.update();
  }

  /**
   * True for the block being rewritten. Once the unfinished version is on disk, as with
   * auto save, it is in the list as another block, so the place counts too.
   */
  isWriting(block: Block): boolean {
    const writing = this.#writing;
    if (!writing) return false;
    if (writing.blockId === block.id) return true;
    if (this.fileOf(writing.document.uri)?.path !== block.path) return false;
    const item = this.placed(writing.document).find((placed) => placed.block.id === block.id);
    return item !== undefined &&
      item.start <= writing.range.end.line && item.start + Math.max(item.count, 1) > writing.range.start.line;
  }

  // --- What is drawn ---

  update(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme === 'file') this.#decorate(editor);
    }
    this.#lensesChanged.fire();
    this.#updateContext();
  }

  #updateContext(): void {
    const editor = vscode.window.activeTextEditor;
    const inReview = editor !== undefined && this.#markedFile(editor.document.uri) !== undefined;
    const name = editor && this.isMarked(editor.document.uri) ? this.#nameOf(editor.document.uri) : undefined;
    void vscode.commands.executeCommand('setContext', 'racoon.inReview', inReview);
    void vscode.commands.executeCommand('setContext', 'racoon.hasReverted',
      name !== undefined && (this.#session()?.reverted(name).length ?? 0) > 0);
    this.#updateStatus();
  }

  /** Tells where the cursor is among the blocks of the file and among the files. */
  #updateStatus(): void {
    const session = this.#session();
    const editor = vscode.window.activeTextEditor;
    const file = editor && this.#markedFile(editor.document.uri);
    const { previous, position, next, send } = this.#bar;
    const here = file && this.blockAt(editor.document, editor.selection.active.line);
    // For the context menu: what is OK offers only to take the OK back.
    void vscode.commands.executeCommand('setContext', 'racoon.blockOk', here !== undefined && session?.status(here) === 'ok');
    void vscode.commands.executeCommand('setContext', 'racoon.blockChange',
      here && !isOnePiece(file) && session?.canRevert(here) && session.status(here) !== 'ok' ? (session.isOwn(here) ? 'own' : 'change') : '');
    void vscode.commands.executeCommand('setContext', 'racoon.fileOk', file !== undefined && session?.isFileOk(file.path));
    const drafts = session?.drafts.length ?? 0;
    // Always in sight: the buttons above the list only show up under the mouse.
    send.text = `$(send) Review and Send (${drafts})`;
    send.tooltip = `Racoon: ${drafts === 1 ? '1 draft' : `${drafts} drafts`} for the agent`;
    if (drafts > 0) send.show();
    else send.hide();
    if (!session || !file) {
      for (const item of [previous, position, next]) item.hide();
      return;
    }
    const files = listedPaths(session).filter((name) => session.isShown(name));
    const filter = filterView(session);
    const writing = file.blocks.find((item) => this.isWriting(item));
    const block = writing ?? here;
    const { done, total } = session.progress([...file.blocks]);
    const piece = isOnePiece(file);
    const partsOk = file.blocks.filter((part) => session.status(part) === 'ok').length;
    const place = !piece ? (block ? `Block ${this.#position(file, block)}` : plural(total, 'block'))
      : block && file.blocks.length > 1 ? `${pieceWords(file).name}, block ${this.#position(file, block)}` : pieceWords(file).name;
    const index = files.indexOf(file.path);
    position.text = `${filter ? '$(filter-filled) ' : ''}${place} · ${index < 0 ? 'Hidden by the filter' : `File ${index + 1}/${files.length}`}`;
    position.tooltip = [
      block && `${[titleOf(block), partOf(block)].filter(Boolean).join(', ')}: ${STATUS[session.status(block)].text}${session.isOwn(block) ? ', edited by you' : ''}`,
      piece ? `${partsOk} of ${plural(file.blocks.length, 'block')} Ok` : `${done} of ${plural(total, 'block')} Ok in this file`,
      filter && `Only these files: ${filter.label}, ${restHidden(filter.hidden)}`,
      'Click to go to another one',
    ].filter(Boolean).join('\n');
    for (const item of [previous, position, next]) item.show();
    this.#reading(block ?? null, file);
  }

  #position(file: FileChange, block: Block): string {
    return `${file.blocks.findIndex((other) => other.id === block.id) + 1}/${file.blocks.length}`;
  }

  #decorate(editor: vscode.TextEditor): void {
    const session = this.#session();
    const bars: Record<BlockStatus, vscode.Range[]> = { needs_review: [], draft: [], sent: [], ok: [] };
    const blocks: Record<BlockStatus, vscode.Range[]> = { needs_review: [], draft: [], sent: [], ok: [] };
    const added: vscode.Range[] = [];
    // Where almost every line is new, coloring them all would point at nothing: the line on the left is enough.
    const colorsLines = !isOnePiece(this.fileOf(editor.document.uri));
    const removed: Record<BlockStatus, vscode.DecorationOptions[]> = { needs_review: [], draft: [], sent: [], ok: [] };
    for (const item of this.isMarked(editor.document.uri) ? this.placed(editor.document) : []) {
      const { block, start, count } = item;
      if (this.isWriting(block)) continue;
      const status = session!.status(block);
      if (count > 0) bars[status].push(new vscode.Range(start, 0, start + count - 1, 0));
      const current = colorsLines ? block.lines.filter((line) => line.kind !== 'removed') : [];
      for (let index = 0, first = 0; index < current.length; index++) {
        if (current[index]!.kind !== 'added') first = index + 1;
        else if (current[index + 1]?.kind !== 'added') {
          const range = new vscode.Range(start + first, 0, start + index, 0);
          blocks[status].push(range);
          if (status !== 'ok') added.push(range);
        }
      }
      // A deletion has no lines to color, so its mark also tells the status, and stays when it is Ok.
      const isDeletion = block.change === 'removed';
      if (status === 'ok' && !isDeletion) continue;
      const state = isDeletion && status !== 'needs_review' ? ` · ${STATUS[status].text}` : '';
      for (const run of removedRuns(block)) {
        const line = Math.min(start + Math.min(run.offset, Math.max(count - 1, 0)), editor.document.lineCount - 1);
        const hover = new vscode.MarkdownString('Old code');
        hover.appendCodeblock(run.lines.join('\n'), editor.document.languageId);
        const only = run.lines[0]!.trim();
        const text = run.lines.length === 1 && only !== '' && only.length <= 100
          ? `− ${only}`
          : `− ${run.lines.length} old ${run.lines.length === 1 ? 'line' : 'lines'}`;
        removed[status].push({
          range: editor.document.lineAt(line).range,
          hoverMessage: hover,
          renderOptions: {
            after: {
              contentText: `${text}${state}`,
              margin: '0 0 0 3em',
              color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
            },
          },
        });
      }
    }
    for (const status of Object.keys(STATUS) as BlockStatus[]) {
      editor.setDecorations(this.#barStyles[status], bars[status]);
      editor.setDecorations(this.#blockStyles[status], blocks[status]);
      editor.setDecorations(this.#removedStyles[status], removed[status]);
    }
    editor.setDecorations(this.#addedStyle, added);
  }

  /** A new or rewritten file is Ok as a whole, at its start and again at its end; each block can be commented on. */
  #pieceLenses(
    document: vscode.TextDocument, file: FileChange,
    lens: (range: vscode.Range, title: string, command?: string, ...args: unknown[]) => vscode.CodeLens,
    arrows: (range: vscode.Range, id: string) => vscode.CodeLens[],
  ): vscode.CodeLens[] {
    const session = this.#session()!;
    const placed = this.placed(document).filter(({ block }) => !this.isWriting(block));
    const open = placed.filter(({ block }) => session.status(block) !== 'ok');
    const first = open[0] ?? placed[0];
    if (!first) return [];
    const at = (line: number) => new vscode.Range(line, 0, line, 0);
    const { id } = first.block;
    const top = at(first.start);
    const several = file.blocks.length > 1;
    const left = file.blocks.filter((block) => session.status(block) !== 'ok');
    const status = session.pieceStatus(first.block);
    const state = [
      pieceWords(file).name,
      several && (left.length > 0 && left.length < file.blocks.length ? `${left.length} of ${plural(file.blocks.length, 'block')} left` : plural(file.blocks.length, 'block')),
      file.blocks.some((block) => session.isOwn(block)) && 'Edited by you',
      // Each block says for itself why it is back.
      status !== 'needs_review' ? STATUS[status].text : !several && sentence(newsAbout(session, file.blocks)),
    ].filter(Boolean).join(' · ');
    const lenses = [...arrows(top, id), lens(top, state)];
    if (status === 'ok') return [...lenses, lens(top, 'Undo', 'racoon.block.undo', id)];

    const unread = left.filter((block) => session.status(block) === 'needs_review').length;
    const ok = unread > 0 && unread < left.length ? 'Ok the Rest' : 'Ok File';
    const canOk = !several || left.some((block) => session.status(block) !== 'draft');
    if (canOk) lenses.push(lens(top, ok, 'racoon.block.ok', id));
    if (file.blocks.some((block) => session.canRevert(block))) lenses.push(lens(top, titleCase(pieceWords(file).action), 'racoon.block.revert', id));
    for (const { block, start } of open) {
      const draft = session.draftOf(block);
      const commented = draft !== undefined && draft.comment.trim() !== '';
      const own = session.status(block);
      const state = own !== 'needs_review' ? STATUS[own].text : sentence(newsText(session.newsOf(block)));
      lenses.push(
        ...(several && state !== '' ? [lens(at(start), state)] : []),
        lens(at(start), several ? `${commented ? 'Edit Comment' : 'Comment'} on ${titleOf(block)}` : commented ? 'Edit Comment' : 'Comment on Block', 'racoon.block.comment', block.id),
        ...(file.editable && block.kind === 'code'
          ? [lens(at(start), draft?.code !== undefined ? 'Edit Code' : 'Propose Code', 'racoon.block.propose', block.id)] : []),
        ...(session.ownOf(block)?.edit ? [lens(at(start), 'Undo Edit', 'racoon.block.undo', block.id)] : []),
      );
    }
    const last = placed.at(-1)!;
    const end = last.start + last.count;
    if (canOk && end - first.start > LONG && end < document.lineCount) lenses.push(...arrows(at(end), last.block.id), lens(at(end), ok, 'racoon.block.ok', id));
    return lenses;
  }

  #lenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const session = this.#session();
    const file = this.fileOf(document.uri);
    if (!session || !this.isMarked(document.uri)) return [];
    const lens = (range: vscode.Range, title: string, command = '', ...args: unknown[]) =>
      new vscode.CodeLens(range, { title, command, arguments: args });
    const lenses: vscode.CodeLens[] = [];
    const name = file?.path ?? this.#nameOf(document.uri);
    // While there are unsaved edits, the line is not known.
    for (const { id, line, own } of document.isDirty || name === undefined ? [] : session.reverted(name)) {
      const { done, undo } = revertWords(own);
      const range = new vscode.Range(Math.min(line, document.lineCount - 1), 0, Math.min(line, document.lineCount - 1), 0);
      lenses.push(lens(range, done), lens(range, titleCase(undo), 'racoon.undoRevert', id));
    }
    if (!file) return lenses;
    const arrows = (range: vscode.Range, id: string) => [
      new vscode.CodeLens(range, { title: '$(arrow-up)', tooltip: 'Previous block', command: 'racoon.previousBlock', arguments: [id] }),
      new vscode.CodeLens(range, { title: '$(arrow-down)', tooltip: 'Next block', command: 'racoon.nextBlock', arguments: [id] }),
    ];
    if (isOnePiece(file)) return [...lenses, ...this.#pieceLenses(document, file, lens, arrows)];
    const rows = this.#actionRows(document);
    const starts = new Set(rows.values());
    for (const item of this.placed(document)) {
      const { block } = item;
      if (this.isWriting(block)) continue;
      const status = session.status(block);
      const top = rows.get(block.id)!;
      const start = new vscode.Range(top, 0, top, 0);
      const own = session.ownOf(block);
      const state = [
        this.#position(file, block), own && 'Edited by you', status !== 'needs_review' ? STATUS[status].text : sentence(newsText(session.newsOf(block))),
      ].filter(Boolean).join(' · ');
      lenses.push(...arrows(start, block.id), lens(start, state));
      const end = item.start + item.count;
      if (item.count > LONG && end < document.lineCount && !starts.has(end)) {
        // The top is out of sight by the time a long block has been read.
        const below = new vscode.Range(end, 0, end, 0);
        lenses.push(...arrows(below, block.id), ...(status === 'ok' ? [] : [lens(below, 'Ok', 'racoon.block.ok', block.id)]));
      }
      // What is done stays quiet: anything else starts with taking the OK back.
      if (status === 'ok') {
        lenses.push(lens(start, 'Undo', 'racoon.block.undo', block.id));
        continue;
      }
      const draft = session.draftOf(block);
      const commented = draft !== undefined && draft.comment.trim() !== '';
      const proposed = draft?.code !== undefined;
      // Short, and always in the same place: the row starts at the indentation of the code.
      lenses.push(
        lens(start, 'Ok', 'racoon.block.ok', block.id),
        lens(start, commented ? 'Edit Comment' : 'Comment on Block', 'racoon.block.comment', block.id),
        ...(file.editable ? [lens(start, proposed ? 'Edit Code' : 'Propose Code', 'racoon.block.propose', block.id)] : []),
        ...(session.canRevert(block)
          ? [lens(start, titleCase(revertWords(own !== undefined).action), 'racoon.block.revert', block.id)] : []),
        ...(own?.edit ? [lens(start, 'Undo Edit', 'racoon.block.undo', block.id)] : []),
      );
    }
    return lenses;
  }
}
