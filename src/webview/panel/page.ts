import type { LineRange } from '../../core/types.ts';
import type { BlockView, CodeVersion, FileView, PanelState, Status, ToExtension } from '../../shared/protocol.ts';
import type { Hints } from '../../shared/shortcuts.ts';
import type { CodeEditor } from './codeEditor.ts';
import type { LineChooser } from './lines.ts';

// The state of the page, which everything else reads and changes.

declare function acquireVsCodeApi(): { postMessage(message: ToExtension): void };

const vscode = acquireVsCodeApi();

/** Decisions, for Undo: a version dropped before them is no longer the last thing that was done. */
const DECIDING: ReadonlySet<ToExtension['type']> = new Set(['approve', 'revert', 'writeCode', 'apply', 'discard', 'withdraw']);

export const post = (message: ToExtension): void => {
  if (DECIDING.has(message.type)) page.lastCancelled = null;
  vscode.postMessage(message);
};

/** What is being written. It is newer than what the extension has saved. */
export interface Entry {
  threadId: string | null;
  comment: string;
  /** The draft as last received, to notice when it is edited elsewhere. */
  received?: string;
  /** Open while the user writes their version of the code. */
  editor?: CodeEditor;
  receivedCode?: string | null;
  /** The version when the editor was opened. */
  opened?: CodeVersion;
}

/** A comment on some lines, by the name of its draft, which it has before it is saved. */
export interface LineEntry {
  blockId: string;
  /** Null when the lines are gone. */
  lines: LineRange | null;
  comment: string;
  received?: string;
}

export const STATUS: Record<Status, string> = {
  needs_review: 'To review', draft: 'Draft', sent: 'Sent', ok: 'Ok',
};

export const REVERTS: Record<string, string> = {
  modified: 'Puts the old code back into the file.',
  'new code': 'Takes the added code out of the file.',
  'deleted code': 'Puts the deleted code back into the file.',
};

export const app = document.getElementById('app')!;

export const entries = new Map<string, Entry>();

export const lineEntries = new Map<string, LineEntry>();

interface Page {
  hints: Hints;
  /** The comment being written about the whole file. */
  fileEntry: { path: string; threadId: string | null; comment: string } | null;
  /** The block whose version was dropped, as long as nothing was decided after it. */
  lastCancelled: string | null;
  /** Everything in the file was Ok when it was opened: it is here to be read again, not to be finished. */
  openedDone: boolean;
  state: PanelState | null;
  activeId: string | null;
  announcedId: string | null;
  rendered: string;
}

export const page: Page = {
  hints: {},
  fileEntry: null,
  lastCancelled: null,
  openedDone: false,
  state: null,
  activeId: null,
  announcedId: null,
  rendered: '',
};

/** Versions dropped with Cancel, until something else is written. */
export const cancelled = new Map<string, { readonly version: CodeVersion; readonly title: string }>();

/** Blocks folded or unfolded by hand, or opened from the list. */
export const folds = new Map<string, boolean>();

export const knownThreads = new Set<string>();

/** The key under which the parts of a new file are folded: all those that are Ok together. */
export const PARTS = 'parts';

/** The parts of a new file, or nothing when each block has its own card. */
export function partsOf(file: FileView | null | undefined): readonly BlockView[] {
  return file?.onePiece ? file.blocks.filter((block) => !block.reverted) : [];
}

/** While a file is being reviewed, what is Ok makes room for the rest. */
export function isFolded(block: BlockView): boolean {
  if (partsOf(page.state?.file).includes(block)) return block.status === 'ok' && !entries.has(block.id) && !(folds.get(PARTS) ?? page.openedDone);
  return block.status === 'ok' && !entries.has(block.id) && (folds.get(block.id) ?? !page.openedDone);
}

/** One version alone looks the same in every view. */
export function hasViews({ blocks, media, onePiece }: FileView): boolean {
  return (media?.old && media.new) || onePiece !== 'new' && blocks.some((block) => block.lines.length > 0);
}

/** Whether only the old code is in sight. What is decided is about the code of now, so there it can only be read. */
export function inOld(): boolean {
  return page.state?.view === 'old' && page.state.file !== null && hasViews(page.state.file);
}

export function withKey(text: string, key: string | undefined): string {
  return key ? `${text} (${key})` : text;
}

/** Tells the extension which block is being read, for the list on the side. */
export function announce(): void {
  if (page.activeId === null || page.activeId === page.announcedId) return;
  page.announcedId = page.activeId;
  post({ type: 'active', blockId: page.activeId });
}

export function activeBlock(): BlockView | undefined {
  return page.state?.file?.blocks.find((candidate) => candidate.id === page.activeId);
}

/** What single parts need from the page as a whole. `main.ts` puts it together before anything runs. */
interface Whole {
  /** Rebuilds the page and puts the focus, the selection and the scroll back. */
  render(): void;
  chooser: LineChooser;
  /** The actions of a new file, which are about the block being read. */
  pieceActions(parts: readonly BlockView[]): HTMLElement;
}

export let whole: Whole;

export function assemble(parts: Whole): void {
  whole = parts;
}

export function render(): void {
  whole.render();
}
