import * as vscode from 'vscode';
import type { Shortcuts } from '../shortcuts.ts';
import { placeBlocks } from '../../core/edits/placeBlocks.ts';
import { placesElsewhere, readWritten, type Region, shiftRegion, type Written } from '../../core/edits/proposal.ts';
import type { Block } from '../../core/types.ts';
import type { Adopted, ReviewSession } from '../../session/session.ts';
import { titleOf } from '../../session/view/words.ts';
import type { EditorReview } from './editorReview.ts';

const SETTLE = 60;
/** Comparing the whole file waits for a pause in typing. */
const LOOK_DELAY = 80;

interface CodeEdit {
  readonly block: Block;
  readonly threadId: string | undefined;
  readonly document: vscode.TextDocument;
  /** The file before the user started. */
  original: string;
  place: { start: number; count: number };
  region: Region;
  /** Auto save has already written the unfinished version to disk. */
  autoSaved: boolean;
  /** Something else changed the file while it had no unsaved edits. */
  foreign: boolean;
  /** The next save is the user's decision to keep this version. */
  writing: boolean;
}

/**
 * Lets the user write their version of a block in the real file, unsaved, where the
 * language support knows the whole project. It then goes to the agent, and the file
 * returns to what it was, or it is saved.
 */
export class CodeEdits {
  readonly #session: () => ReviewSession | null;
  readonly #editors: EditorReview;
  readonly #adopted: (result: Adopted) => void;
  readonly #restored: (uri: vscode.Uri) => void;
  readonly #lensesChanged = new vscode.EventEmitter<void>();
  readonly #style: vscode.TextEditorDecorationType;
  readonly #elsewhereStyle: vscode.TextEditorDecorationType;
  readonly #disposables: vscode.Disposable[];
  readonly #shortcuts: Shortcuts;
  #edit: CodeEdit | null = null;
  /** What the user changed away from the block; it is part of their version too. */
  #elsewhere: readonly { start: number; count: number }[] = [];
  #looking: ReturnType<typeof setTimeout> | undefined;

  constructor(
    session: () => ReviewSession | null,
    editors: EditorReview,
    /** Called when the user's version was saved into the file. */
    adopted: (result: Adopted) => void,
    /** Called when the file is again what it was before the user started. */
    restored: (uri: vscode.Uri) => void,
    shortcuts: Shortcuts,
  ) {
    this.#session = session;
    this.#editors = editors;
    this.#adopted = adopted;
    this.#restored = restored;
    this.#shortcuts = shortcuts;
    const style = () => vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderStyle: 'solid',
      borderWidth: '0 0 0 3px',
      borderColor: new vscode.ThemeColor('charts.orange'),
      backgroundColor: new vscode.ThemeColor('racoon.editBackground'),
      overviewRulerColor: new vscode.ThemeColor('charts.orange'),
      overviewRulerLane: vscode.OverviewRulerLane.Center,
    });
    this.#style = style();
    this.#elsewhereStyle = style();
    this.#disposables = [
      shortcuts.onChange(() => this.#lensesChanged.fire()),
      this.#lensesChanged,
      this.#style,
      this.#elsewhereStyle,
      vscode.languages.registerCodeLensProvider({ scheme: 'file' }, {
        onDidChangeCodeLenses: this.#lensesChanged.event,
        provideCodeLenses: (document) => this.#lenses(document),
      }),
      vscode.workspace.onDidChangeTextDocument((event) => this.#typed(event)),
      vscode.workspace.onWillSaveTextDocument(({ document, reason }) => {
        if (document !== this.#edit?.document) return;
        const edit = this.#edit;
        if (reason !== vscode.TextDocumentSaveReason.Manual) {
          edit.autoSaved = true;
          return;
        }
        edit.writing = true;
        // A save that failed, for example over a newer file, decides nothing.
        setTimeout(() => (edit.writing = false), 5000);
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (document === this.#edit?.document && this.#edit.writing) void this.#written();
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (document === this.#edit?.document) this.#end();
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => {
        this.#draw();
        this.#drawElsewhere();
      }),
    ];
  }

  dispose(): void {
    clearTimeout(this.#looking);
    for (const item of this.#disposables) item.dispose();
  }

  get active(): boolean {
    return this.#edit !== null;
  }

  // --- Starting ---

  /** Opens the block for editing, with the code already proposed for it, if any. */
  async start(block: Block, viewColumn = vscode.ViewColumn.Active): Promise<void> {
    const session = this.#session();
    if (!session) return;
    if (this.#edit) {
      const { block: open } = this.#edit;
      const same = this.#editors.isWriting(block);
      await this.#show();
      if (same) return;
      if (this.#read().changed) {
        void vscode.window.showWarningMessage(`Finish your version of ${titleOf(open)} first: propose it, write it to the file or cancel it.`);
        return;
      }
      this.#end();
    }
    if (!session.findFile(block.path)?.editable) {
      void vscode.window.showWarningMessage('Racoon can only change regular UTF-8 text files.');
      return;
    }
    const { document } = await this.#editors.open(block, viewColumn);
    if (document.isDirty) {
      // Proposing puts the saved file back, which would also drop these edits.
      const save = 'Save the File';
      const answer = await vscode.window.showWarningMessage(
        'This file has unsaved changes. Save it before writing your version of the block.', save,
      );
      if (answer !== save || !(await document.save())) return;
      await session.refresh();
    }
    const placed = this.#editors.placed(document).find((item) => item.block.id === block.id);
    if (!placed) {
      void vscode.window.showWarningMessage('The block has changed in the meantime. Read the new version.');
      return;
    }
    const draft = session.threadsOf(block).find((thread) => thread.state === 'draft');
    this.#edit = {
      block, document, threadId: draft?.id,
      original: document.getText(),
      place: { start: placed.start, count: placed.count },
      region: this.#regionAt(document, placed),
      autoSaved: false, foreign: false, writing: false,
    };
    this.#changed();
    if (draft?.code !== undefined) await this.#restore(draft.code, session.outsideOf(draft.id));
  }

  #regionAt(document: vscode.TextDocument, { start, count }: { start: number; count: number }): Region {
    return {
      start: document.offsetAt(new vscode.Position(start, 0)),
      end: document.offsetAt(count === 0 ? new vscode.Position(start, 0) : document.lineAt(start + count - 1).range.end),
    };
  }

  /** Puts a proposal that was written earlier back on the page. */
  async #restore(code: string, outside: Written['outside']): Promise<void> {
    const { document, region, place } = this.#edit!;
    const edit = new vscode.WorkspaceEdit();
    const end = document.positionAt(region.end);
    edit.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(region.start),
        code === '' && end.line + 1 < document.lineCount ? new vscode.Position(end.line + 1, 0) : end,
      ),
      code === '' || place.count > 0 ? code : `${code}\n`,
    );
    for (const { line, removed, added } of outside) {
      edit.replace(
        document.uri,
        new vscode.Range(line - 1, 0, line - 1 + removed.length, 0),
        added.map((text) => `${text}\n`).join(''),
      );
    }
    await vscode.workspace.applyEdit(edit);
  }

  // --- While writing ---

  #typed({ document, contentChanges, reason }: vscode.TextDocumentChangeEvent): void {
    const edit = this.#edit;
    if (!edit || document !== edit.document || contentChanges.length === 0) return;
    // Offsets are all about the text before the event, so start from the end.
    for (const change of [...contentChanges].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
      edit.region = shiftRegion(edit.region, {
        offset: change.rangeOffset, length: change.rangeLength, text: change.text,
      });
    }
    this.#changed();
    if (reason !== undefined || edit.writing) return;
    const { version } = document;
    const settled = () => this.#edit === edit && document.version === version && !document.isDirty && !edit.writing;
    setTimeout(async () => {
      // VS Code may report unsaved changes late, so only the disk can tell where the text came from.
      if (settled() && (await this.#isOnDisk(document)) && settled()) this.#reloaded(edit);
    }, SETTLE);
  }

  async #isOnDisk(document: vscode.TextDocument): Promise<boolean> {
    try {
      const saved = new TextDecoder().decode(await vscode.workspace.fs.readFile(document.uri));
      return saved.replaceAll('\r', '') === document.getText().replaceAll('\r', '');
    } catch {
      return false;
    }
  }

  /** The file changed on disk, so the text on screen was not typed by the user. */
  #reloaded(edit: CodeEdit): void {
    if (edit.writing || edit.document.getText() === edit.original) return;
    if (edit.autoSaved) {
      edit.foreign = true;
      return;
    }
    const [placed] = placeBlocks([edit.block], edit.document.getText().split('\n'));
    if (!placed) {
      this.#end();
      void vscode.window.showWarningMessage('This block was changed by someone else. Read the new version before proposing code.');
      return;
    }
    edit.original = edit.document.getText();
    edit.place = { start: placed.start, count: placed.count };
    edit.region = this.#regionAt(edit.document, placed);
    this.#changed();
  }

  #read(): Written & { changed: boolean } {
    const { document, original, place, region, foreign } = this.#edit!;
    const written = readWritten(original, document.getText(), place, region);
    const before = readWritten(original, original, place, this.#originalRegion());
    return {
      ...written,
      // With changes by others mixed in, only the block is surely the user's.
      outside: foreign ? [] : written.outside,
      changed: written.code !== before.code || written.outside.length > 0,
    };
  }

  #originalRegion(): Region {
    const { original, place } = this.#edit!;
    const lines = original.split('\n');
    const start = lines.slice(0, place.start).reduce((sum, line) => sum + line.length + 1, 0);
    const text = lines.slice(place.start, place.start + place.count).join('\n');
    return { start, end: start + text.replace(/\r$/, '').length };
  }

  // --- Finishing ---

  /** Keeps the version as a draft for the agent and puts the file back. */
  async propose(): Promise<void> {
    const edit = this.#edit;
    const session = this.#session();
    if (!edit || !session) return;
    const { code, outside, changed } = this.#read();
    if (!changed) {
      void vscode.window.setStatusBarMessage('Nothing to propose: the code is the same.', 4000);
      return;
    }
    const comment = session.drafts.find((thread) => thread.id === edit.threadId)?.comment ?? '';
    if (!session.saveDraft(edit.block.id, { comment, code, outside, base: session.findBlock(edit.block.id) ?? edit.block }, edit.threadId)) {
      void vscode.window.showWarningMessage('The block has changed in the meantime. Your version is still in the editor; copy what you need.');
      return;
    }
    await this.#putBack();
  }

  /** Saves the version into the file, without the agent. */
  async write(): Promise<void> {
    const edit = this.#edit;
    if (!edit) return;
    if (!edit.document.isDirty) {
      // Auto save was faster.
      if (this.#read().changed) await this.#written();
      else void vscode.window.setStatusBarMessage('Nothing to write: the code is the same.', 4000);
      return;
    }
    edit.writing = true;
    if (!(await edit.document.save())) {
      edit.writing = false;
      void vscode.window.showWarningMessage('The file could not be saved. Your version is still in the editor.');
    }
  }

  async cancel(): Promise<void> {
    if (!this.#edit) return;
    if (this.#read().changed) {
      const discard = 'Discard';
      const answer = await vscode.window.showWarningMessage(
        `Discard your version of ${titleOf(this.#edit.block)}?`,
        { modal: true, detail: 'The file goes back to what it was before you started.' },
        discard,
      );
      if (answer !== discard) return;
    }
    await this.#putBack();
  }

  async #written(): Promise<void> {
    const edit = this.#edit;
    const session = this.#session();
    if (!edit || !session) return;
    const { lines, outside, changed } = this.#read();
    this.#end();
    if (!changed) return;
    this.#adopted(await session.adopt(edit.block, lines, outside, edit.threadId));
  }

  async #putBack(): Promise<void> {
    const { uri } = this.#edit!.document;
    const { autoSaved } = this.#edit!;
    await this.#restoreFile();
    // The list may still hold the unfinished version.
    if (autoSaved) await this.#session()?.refresh();
    this.#restored(uri);
  }

  /** Returns the file to what it was before the user started. */
  async #restoreFile(): Promise<void> {
    const edit = this.#edit!;
    const { document, original, region, foreign } = edit;
    await this.#show();
    const before = this.#originalRegion();
    this.#end();
    if (!edit.autoSaved) {
      if (document.isDirty) await vscode.commands.executeCommand('workbench.action.files.revert');
      return;
    }
    const change = new vscode.WorkspaceEdit();
    const all = new vscode.Range(0, 0, document.lineCount, 0);
    if (foreign) {
      change.replace(
        document.uri,
        new vscode.Range(document.positionAt(region.start), document.positionAt(region.end)),
        original.slice(before.start, before.end),
      );
    } else {
      change.replace(document.uri, all, original);
    }
    await vscode.workspace.applyEdit(change);
    await document.save();
  }

  #end(): void {
    this.#edit = null;
    this.#changed();
  }

  async #show(): Promise<void> {
    const { document, region } = this.#edit!;
    const active = vscode.window.activeTextEditor;
    if (active?.document === document) return;
    const visible = vscode.window.visibleTextEditors.find((editor) => editor.document === document);
    const start = document.positionAt(region.start);
    await vscode.window.showTextDocument(document, {
      ...(visible?.viewColumn !== undefined && { viewColumn: visible.viewColumn }),
      selection: visible?.selection ?? new vscode.Range(start, start),
    });
  }

  // --- What is drawn ---

  #changed(): void {
    void vscode.commands.executeCommand('setContext', 'racoon.writing', this.#edit !== null);
    const edit = this.#edit;
    this.#editors.setWriting(edit && {
      blockId: edit.block.id,
      document: edit.document,
      range: new vscode.Range(edit.document.positionAt(edit.region.start), edit.document.positionAt(edit.region.end)),
    });
    this.#lensesChanged.fire();
    this.#draw();
    clearTimeout(this.#looking);
    if (edit) this.#looking = setTimeout(() => this.#look(), LOOK_DELAY);
    else this.#look();
  }

  #look(): void {
    const before = this.#elsewhere.length;
    this.#elsewhere = this.#edit ? placesElsewhere(this.#edit.place, this.#read()) : [];
    this.#drawElsewhere();
    if (this.#elsewhere.length !== before) this.#lensesChanged.fire();
  }

  #drawElsewhere(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const mine = editor.document === this.#edit?.document ? this.#elsewhere : [];
      // Where lines were only deleted there is nothing to color.
      editor.setDecorations(this.#elsewhereStyle, mine.filter(({ count }) => count > 0)
        .map(({ start, count }) => new vscode.Range(start, 0, start + count - 1, 0)));
    }
  }

  /** Goes to the next change away from the block, and from the last one to the first. */
  async showElsewhere(): Promise<void> {
    if (!this.#edit) return;
    this.#look();
    await this.#show();
    const editor = vscode.window.activeTextEditor;
    const next = this.#elsewhere.find(({ start }) => start > (editor?.selection.active.line ?? 0)) ?? this.#elsewhere[0];
    if (!editor || !next) return;
    const at = editor.document.validatePosition(new vscode.Position(next.start, 0));
    editor.selection = new vscode.Selection(at, at);
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  #draw(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const { document } = editor;
      const range = document === this.#edit?.document && new vscode.Range(
        document.positionAt(this.#edit.region.start), document.positionAt(this.#edit.region.end),
      );
      editor.setDecorations(this.#style, range ? [range] : []);
    }
  }

  #lenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const edit = this.#edit;
    if (document !== edit?.document) return [];
    const start = document.positionAt(edit.region.start);
    // Saving is a key of VS Code; the others are ours.
    const save = this.#shortcuts.hint('done') && (process.platform === 'darwin' ? ' (⌘S)' : ' (Ctrl+S)');
    return [
      { title: 'Propose to Agent', command: 'racoon.write.propose', tooltip: this.#shortcuts.tip('The agent gets your code; the file goes back to what it was', 'done') },
      { title: 'Write to File', command: 'racoon.write.file', tooltip: `Saves your code now, without the agent; you can still comment on it${save}` },
      { title: 'Cancel', command: 'racoon.write.cancel', tooltip: this.#shortcuts.tip('Drops your version', 'cancel') },
      ...(this.#elsewhere.length > 0 ? [{
        title: `+${this.#elsewhere.length} ${this.#elsewhere.length === 1 ? 'change' : 'changes'} elsewhere`,
        command: 'racoon.write.elsewhere',
        tooltip: 'You also changed this file away from the block. It is part of your version. Click to see where.',
      }] : []),
    ].map((command) => new vscode.CodeLens(new vscode.Range(start, start), command));
  }
}
