import * as vscode from 'vscode';
import type { Block, Thread } from '../../core/types.ts';
import type { ReviewSession } from '../../session/session.ts';
import type { LineView } from '../../shared/protocol.ts';
import { proposalLines } from '../../session/view/lines.ts';
import { titleOf } from '../../session/view/words.ts';
import { appendChanges } from './codeMarkdown.ts';
import { type EditorReview, fitsEditor } from './editorReview.ts';

/** A comment on screen, tied to the thread it shows. */
export interface ShownComment extends vscode.Comment {
  readonly threadId: string;
}

interface Shown {
  readonly view: vscode.CommentThread;
  /** What was drawn last, to leave unchanged comments alone. */
  drawn: string;
}

/** Shows comments in the editor and saves the ones written there. */
export class EditorComments {
  readonly #session: () => ReviewSession | null;
  readonly #editors: EditorReview;
  readonly #controller = vscode.comments.createCommentController('racoon', 'Racoon');
  readonly #shown = new Map<string, Shown>();
  #blocks = '';
  /** Files where VS Code knows which lines can be commented on. */
  readonly #answered = new Set<string>();
  /** A block that is OK and may still be commented on: the user has just written it. */
  #invited: string | null = null;
  #rangesAsked: (() => void) | null = null;

  #marks = 0;

  constructor(session: () => ReviewSession | null, editors: EditorReview) {
    this.#session = session;
    this.#editors = editors;
    editors.onMarksChange(() => {
      this.#marks += 1;
      this.update();
    });
    this.#controller.options = {
      prompt: 'Comment for the agent',
      placeHolder: 'What should the agent change?',
    };
  }

  dispose(): void {
    this.#controller.dispose();
  }

  // --- Drawing ---

  update(): void {
    const session = this.#session();
    if (!session) return;
    const open = (block: Block) => session.status(block) !== 'ok' || block.id === this.#invited;
    const blocks = session.snapshot.files.map((file) => file.blocks.map((block) => `${block.id}${open(block)}`).join()).join(';') + this.#marks;
    if (blocks !== this.#blocks) {
      this.#blocks = blocks;
      this.#answered.clear();
      // A new provider makes VS Code ask for the ranges again.
      this.#controller.commentingRangeProvider = {
        provideCommentingRanges: (document) => {
          const file = this.#editors.isMarked(document.uri) ? this.#editors.fileOf(document.uri) : undefined;
          if (!file) return null;
          this.#answered.add(document.uri.toString());
          this.#rangesAsked?.();
          const ranges = this.#editors.placed(document).filter(({ block }) => open(block)).map(({ block }) => this.#editors.rangeOf(block)!);
          return { enableFileComments: file.blocks.length === 0 || file.blocks.some(open), ranges };
        },
      };
    }

    const current = new Set<string>();
    for (const thread of [...session.fileThreads(), ...session.looseThreads(), ...this.#onBlocks(session)]) {
      if (!fitsEditor(session.findFile(thread.track.path)) || !this.#editors.isMarked(this.#editors.uriOf(thread.track.path))) continue;
      current.add(thread.id);
      this.#draw(session, thread);
    }
    for (const [id, { view }] of [...this.#shown]) {
      // An open edit stays, so that nothing being written is lost.
      if (current.has(id) || this.#editing(view)) continue;
      view.dispose();
      this.#shown.delete(id);
    }
  }

  /** Draws the comments of a file anew: VS Code had moved them along with edits now undone. */
  redraw(uri: vscode.Uri): void {
    for (const [id, { view }] of [...this.#shown]) {
      if (view.uri.toString() !== uri.toString() || this.#editing(view)) continue;
      view.dispose();
      this.#shown.delete(id);
    }
    this.update();
  }

  #onBlocks(session: ReviewSession): Thread[] {
    return session.snapshot.files.flatMap((file) => file.blocks.flatMap((block) => session.threadsOf(block)));
  }

  #editing(view: vscode.CommentThread): boolean {
    return view.comments.some((comment) => comment.mode === vscode.CommentMode.Editing);
  }

  #draw(session: ReviewSession, thread: Thread, force = false): void {
    const block = session.blockOf(thread);
    const uri = this.#editors.uriOf(thread.track.path);
    let shown = this.#shown.get(thread.id);
    // While the block itself is being edited, its comment stays where it was.
    const range = block?.kind === 'code'
      ? (this.#editors.rangeOf(block) ?? shown?.view.range ?? this.#editors.savedRangeOf(block))
      : undefined;
    if (shown && shown.view.uri.toString() !== uri.toString()) {
      shown.view.dispose();
      shown = undefined;
    }
    if (!shown) {
      const view = this.#controller.createCommentThread(uri, range!, []);
      view.range = range;
      view.canReply = false;
      view.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      shown = { view, drawn: '' };
      this.#shown.set(thread.id, shown);
    }
    const { view } = shown;
    if (this.#editing(view) && !force) return;
    const { state, comment, code, outside = [], own = false } = thread;
    const changed = session.changedSince(thread);
    const drawn = JSON.stringify([state, comment, code, outside, own, thread.number, vscode.window.activeColorTheme.kind, changed, range?.start.line, range?.end.line, !block]);
    if (drawn === shown.drawn) return;
    shown.drawn = drawn;

    if (!view.range !== !range || (range && !view.range?.isEqual(range))) view.range = range;
    const subject =
      `${thread.number !== undefined && state === 'sent' ? `You asked #${thread.number} · ` : ''}${thread.track.kind === 'file' ? 'Whole file'
      : block ? titleOf(block)
      : `${thread.track.label ?? 'Code'} · rewritten, or not among the current changes`}`;
    const news =
      own && !changed ? 'about code you wrote'
      : state === 'sent' ? (changed ? (block ? 'changed after your comment' : thread.track.kind === 'file' ? 'the file has changed since' : '') : 'the code has not changed yet')
      : block && changed ? 'the code changed after you wrote this'
      : '';
    view.label = [subject, news].filter(Boolean).join(' · ');
    // Once the code has changed, the actions on the block settle the request, or go on with it.
    view.contextValue = state === 'sent' && changed ? (block ? 'answered' : thread.track.kind === 'file' ? 'sentFile' : 'sent') : state;
    const comments: ShownComment[] = [];
    if (code !== undefined) {
      const text = new vscode.MarkdownString();
      const line = (kind: LineView['kind']) => (item: string): LineView =>
        ({ kind, oldNo: null, newNo: null, spans: [[item, '', false]] });
      // VS Code shows a dozen lines before it scrolls, and the block itself is right above.
      const lines = code === '' ? [line('gap')('Delete this code.')] : proposalLines(thread, 1)!;
      for (const change of outside) {
        lines.push(
          line('gap')(''),
          line('gap')(`Also at line ${change.line}:`),
          ...change.removed.map(line('removed')),
          ...change.added.map(line('added')),
        );
      }
      appendChanges(text, lines);
      comments.push({
        threadId: thread.id,
        author: { name: 'Your code' },
        body: text,
        mode: vscode.CommentMode.Preview,
        contextValue: state === 'draft' ? 'code' : 'sentCode',
      });
    }
    // Below the code, as in the panel.
    if (comment.trim() !== '' || code === undefined) comments.push(this.#comment(thread, comment));
    view.comments = comments;
  }

  #comment(thread: Thread, body: string, mode = vscode.CommentMode.Preview): ShownComment {
    return {
      threadId: thread.id,
      author: { name: thread.state === 'draft' ? 'Draft, not sent yet' : 'You asked' },
      body,
      mode,
      // With code, the draft is deleted from the row of the code.
      contextValue: thread.state === 'draft' && thread.code !== undefined ? 'draftNote' : thread.state,
    };
  }

  // --- Writing ---

  /** Opens the comment on a block, or a new one, in the active editor. */
  async write(block: Block): Promise<void> {
    const draft = this.#session()?.threadsOf(block).find((thread) => thread.state === 'draft');
    if (draft) {
      this.edit(draft);
      return;
    }
    if (this.#session()?.status(block) === 'ok') await this.#invite(block);
    else await this.#ready(block.path);
    const range = this.#editors.rangeOf(block);
    this.#editors.reach(block);
    if (range) await this.#startNew({ range });
  }

  /** VS Code opens a comment only where it knows that comments are allowed. */
  async #invite(block: Block): Promise<void> {
    if (this.#invited === block.id) return;
    this.#invited = block.id;
    this.update();
    await this.#ready(block.path);
  }

  /** Waits until VS Code has asked where the file can be commented on. */
  async #ready(file: string): Promise<void> {
    if (this.#answered.has(this.#editors.uriOf(file).toString())) return;
    await new Promise<void>((resolve) => {
      this.#rangesAsked = resolve;
      setTimeout(resolve, 1000);
    });
    this.#rangesAsked = null;
    // The answer still has to reach the editor.
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  async writeOnFile(file: string): Promise<void> {
    const draft = this.#session()?.fileThreads(file).find((thread) => thread.state === 'draft');
    if (draft) {
      this.edit(draft);
      return;
    }
    await this.#ready(file);
    await this.#startNew({ fileComment: true });
  }

  async #startNew(where: { range: vscode.Range } | { fileComment: true }): Promise<void> {
    const at = 'range' in where && {
      startLineNumber: where.range.start.line + 1,
      startColumn: 1,
      endLineNumber: where.range.end.line + 1,
      endColumn: 1,
    };
    await vscode.commands.executeCommand('workbench.action.addComment', at ? { range: at } : where);
  }

  edit(thread: Thread): void {
    const view = this.#shown.get(thread.id)?.view;
    if (!view) return;
    view.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    if (this.#editing(view)) return;
    const rest = view.comments.filter((comment) => !comment.contextValue?.startsWith('draft'));
    view.comments = [...rest, this.#comment(thread, thread.comment, vscode.CommentMode.Editing)];
  }

  /**
   * A closed comment box leaves the keyboard focus nowhere. The next key press must
   * reach the editor, with the cursor still in the same block.
   */
  async #returnToEditor(uri: vscode.Uri, close: () => void): Promise<void> {
    const editor = vscode.window.visibleTextEditors.find((open) => open.document.uri.toString() === uri.toString());
    const selection = editor?.selection;
    close();
    if (!editor || !selection) return;
    // VS Code removes the box a moment later.
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Not `showTextDocument`: that would leave a comparison for a normal tab.
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    editor.selection = selection;
  }

  /** Takes over what was written in a new comment box. */
  async create({ thread: view, text }: vscode.CommentReply): Promise<void> {
    const session = this.#session();
    const file = this.#editors.fileOf(view.uri);
    if (!session || text.trim() === '') return;
    let saved = false;
    if (file && !view.range) {
      const draft = session.fileThreads(file.path).find((thread) => thread.state === 'draft');
      saved = session.saveFileDraft(file.path, [draft?.comment, text].filter(Boolean).join('\n\n'), draft?.id);
    } else if (file && view.range) {
      const document = vscode.workspace.textDocuments.find((open) => open.uri.toString() === view.uri.toString());
      const block = document && this.#editors.blockAt(document, view.range.end.line);
      const draft = block && session.threadsOf(block).find((thread) => thread.state === 'draft');
      saved = block !== undefined && session.saveDraft(
        block.id,
        // One draft per block: a second comment joins the first.
        { comment: [draft?.comment, text].filter(Boolean).join('\n\n'), code: draft?.code },
        draft?.id,
      );
    }
    if (saved) await this.#returnToEditor(view.uri, () => view.dispose());
    else void vscode.window.showWarningMessage('The code here has changed. Your text is kept; copy it to a comment on the new version.');
  }

  /** Saves an edited comment. */
  async save(comment: ShownComment): Promise<void> {
    const session = this.#session();
    const shown = this.#shown.get(comment.threadId);
    if (!session || !shown) return;
    const text = typeof comment.body === 'string' ? comment.body : comment.body.value;
    const thread = session.drafts.find((draft) => draft.id === comment.threadId);
    if (!thread) {
      void vscode.window.showWarningMessage('This draft was sent or deleted meanwhile. Copy your text to a new comment.');
      return;
    }
    await this.#returnToEditor(shown.view.uri, () => {
      this.#endEdit(shown);
      if (thread.track.kind === 'file') session.saveFileDraft(thread.track.path, text, thread.id);
      else session.saveDraft(session.blockOf(thread)?.id ?? '', { comment: text, code: thread.code }, thread.id);
    });
  }

  async cancel(comment: ShownComment): Promise<void> {
    const shown = this.#shown.get(comment.threadId);
    if (!shown) return;
    await this.#returnToEditor(shown.view.uri, () => {
      this.#endEdit(shown);
      this.update();
    });
  }

  #endEdit(shown: Shown): void {
    shown.view.comments = shown.view.comments.map((comment) => ({ ...comment, mode: vscode.CommentMode.Preview }));
    shown.drawn = '';
  }

  /** The thread behind a comment or a comment box, as commands receive them. */
  threadIdOf(item: vscode.CommentThread | ShownComment): string | undefined {
    if ('threadId' in item) return item.threadId;
    return [...this.#shown].find(([, { view }]) => view === item)?.[0];
  }
}
