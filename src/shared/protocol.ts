import type { TableChange } from '../core/formats/csv.ts';
import type { CellChange } from '../core/formats/notebook.ts';
import type { DocumentChange } from '../core/formats/markdown.ts';
import type { ArchivedFile } from '../core/formats/archives.ts';
import type { FontFacts, MediaKind } from '../core/formats/media.ts';
import type { FilePart } from '../core/edits/extend.ts';
import type { OutsideChange } from '../core/edits/proposal.ts';
import type { LineRange } from '../core/types.ts';
import type { CodeView } from './codeView.ts';
import type { Hints, KeyAction } from './shortcuts.ts';

/** Messages between the extension and the review panel. */

export type Status = 'needs_review' | 'draft' | 'sent' | 'ok';

/** `mark` tells that these characters differ from the other version of the line. */
export type Span = readonly [text: string, style: string, mark: boolean];

export interface LineView {
  /** `gap` stands for unchanged lines that are left out. */
  readonly kind: 'context' | 'added' | 'removed' | 'gap';
  readonly oldNo: number | null;
  readonly newNo: number | null;
  readonly spans: readonly Span[];
}

export interface ThreadView {
  readonly id: string;
  readonly state: 'draft' | 'sent';
  readonly comment: string;
  /** What the proposed code changes; no lines means the block is deleted. */
  readonly code: readonly LineView[] | null;
  /** The proposed code itself. */
  readonly text: string | null;
  /** Changes the proposed code needs elsewhere in the file. */
  readonly outside: readonly OutsideChange[];
  /** The lines of `outside` are still the ones in the file. */
  readonly outsideFits: boolean;
  /** About code the user wrote. */
  readonly own: boolean;
  /** What it is about, its block or its lines, is no longer as it was when this was written or sent. */
  readonly changed: boolean;
  /** It is about some lines, not the whole block. */
  readonly onLines: boolean;
  /** Where they are now; null when they are gone, or when it is about the whole block. */
  readonly lines: LineRange | null;
  /** The block changed, even if its lines did not. */
  readonly blockChanged: boolean;
  /** A new comment goes on with this one. */
  readonly continued: boolean;
  /** Its number in the last message. */
  readonly number: number | null;
  /** What was asked about the same code before, from the first request on. */
  readonly earlier: readonly string[];
  readonly oldCode: string;
  /** What it is about: the whole file, a whole block with its name, or some lines. */
  readonly subject: string;
  /** Without a block: what became of the code, and whether there is something to open. */
  readonly where: { readonly text: string; readonly canOpen: boolean } | null;
}

/** The user's version of a block, with what it changes in the lines around it. */
export interface CodeVersion {
  readonly code: string;
  /** Missing: only the block was in sight, so what was changed elsewhere before stays. */
  readonly outside?: readonly OutsideChange[];
  /** The content of the file that the lines of `outside` are about. */
  readonly version?: string;
}

/** Lines right next to a block, as they are in the file. */
export interface Around {
  readonly above: readonly string[];
  readonly below: readonly string[];
  /** Where the block starts, and how many lines the file has. */
  readonly first: number;
  readonly total: number;
  /** The functions and other blocks of the file, to offer places to stop at. */
  readonly parts: readonly FilePart[];
  readonly version: string;
}

export interface BlockView {
  readonly id: string;
  /** It changed after the user decided about it. Without lines it is not certain what is new, so all of it is to be read. */
  readonly news: { readonly text: string; readonly lines: readonly LineView[] | null } | null;
  readonly title: string;
  /** What a comment on it is about. */
  readonly subject: string;
  readonly place: string;
  readonly change: string;
  readonly status: Status;
  readonly note: string | null;
  /** Written by the user, with the code from before, when it is known. */
  readonly edited: { readonly before: string | null } | null;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly LineView[];
  /** The formatted text, for Markdown, or the table, for separated values. */
  readonly preview: DocumentChange | TableChange | null;
  /** For a cell of a notebook, whose code is then in `lines`. */
  readonly cell: CellChange | null;
  /** The block as it is in the file now. */
  readonly code: string;
  /** The block as it was before the change; null when there was nothing. */
  readonly oldCode: string | null;
  /** The first line of `code` in the file. */
  readonly firstLine: number;
  /** Tells apart the contents the file had; line numbers only hold for one of them. */
  readonly version: string;
  /** What putting the old code back is called for this block; null when it cannot be done. */
  readonly revert: string | null;
  /** The old code was put back: what happened, and what Undo is called. */
  readonly reverted: { readonly done: string; readonly undo: string } | null;
  readonly canPropose: boolean;
  /** The lines of the file that are in the block, for comments on lines; the others are only shown around it. */
  readonly commentable: { readonly first: number; readonly last: number } | null;
  readonly canOpen: boolean;
  readonly threads: readonly ThreadView[];
}

export interface FileView {
  readonly path: string;
  readonly note: string | null;
  readonly blocks: readonly BlockView[];
  /** Comments about the whole file. */
  readonly comments: readonly ThreadView[];
  readonly canComment: boolean;
  /** It changed as a whole, so its only block stands for the file. */
  readonly whole: boolean;
  /** A new file, or one edited almost everywhere, is shown on one card; its blocks are the parts that can be commented on. */
  readonly onePiece: 'new' | 'rewritten' | null;
  /** For images, sound, video, fonts and archives: which versions there are. Their content is asked for apart. */
  readonly media: { readonly kind: MediaKind; readonly version: string; readonly old: boolean; readonly new: boolean } | null;
  /** Comments whose block could not be found again. */
  readonly loose: readonly ThreadView[];
}

/** Something to be shown or played; without an address when it is too large. */
export interface MediaData {
  readonly bytes: number;
  readonly url: string | null;
  /** The sound of a video is in AAC, which not every player knows. */
  readonly aac?: boolean;
  /** For fonts; null when only the page may be able to read it. */
  readonly font?: FontFacts | null;
  /** For archives, which have no address; null when damaged, left out when too large. */
  readonly files?: readonly ArchivedFile[] | null;
}

interface HintsMessage { readonly type: 'hints'; readonly hints: Hints }

interface FocusMessage { readonly type: 'focused'; readonly on: boolean }

/** The kinds of files being looked at. */
export interface FilterView {
  readonly label: string;
  /** How many are not Ok yet in the files shown. */
  readonly left: number;
  /** The same in the other files, as text; null when nothing is left there. */
  readonly hidden: string | null;
}

export interface PanelState {
  readonly scope: string;
  readonly error: string | null;
  readonly done: number;
  readonly total: number;
  /** Said when no block is left to review. */
  readonly finished: string | null;
  readonly drafts: number;
  /** Among the files the filter shows; -1 when this one is not. */
  readonly fileIndex: number;
  readonly fileCount: number;
  readonly filter: FilterView | null;
  /** There is a file to go to before this one. */
  readonly hasPrevious: boolean;
  /** The file to go to after this one, by its path. */
  readonly nextFile: string | null;
  /** Previous and next stop at what is OK too. */
  readonly withOk: boolean;
  /** Next goes first to blocks that changed after a comment; some of them were not shown yet. */
  readonly hasAnswers: boolean;
  /** How the code of the blocks is shown. */
  readonly view: CodeView;
  /** Files that can be formatted are, in every view. */
  readonly preview: boolean;
  readonly file: FileView | null;
}

export type ToPanel =
  | HintsMessage
  /** A shortcut was pressed while the page had the focus. */
  | { readonly type: 'key'; readonly action: KeyAction }
  | { readonly type: 'state'; readonly state: PanelState }
  /** Moves the focus to a block of the file shown last, or to one of its comments. */
  | { readonly type: 'focus'; readonly blockId: string; readonly threadId?: string }
  /** Opens the comment about the whole file. */
  | { readonly type: 'commentFile' }
  /** Opens the code of a block for writing. */
  | { readonly type: 'write'; readonly blockId: string }
  /** The answer to `around`; null when the file is no longer the one shown. */
  | { readonly type: 'around'; readonly blockId: string; readonly around: Around | null }
  /** The answer to `media`; null for a version that is not there. */
  | { readonly type: 'media'; readonly path: string; readonly version: string; readonly old: MediaData | null; readonly new: MediaData | null }
  /** The answer to `colors`: for each line, its pieces with their styles. */
  | { readonly type: 'colors'; readonly blockId: string; readonly code: string; readonly lines: readonly (readonly (readonly [string, string])[])[] };

export type ToExtension =
  | FocusMessage
  /** The block being read has changed. */
  | { type: 'active'; blockId: string }
  | { readonly type: 'view'; readonly view: CodeView }
  | { readonly type: 'preview'; readonly on: boolean }
  | { readonly type: 'media'; readonly path: string; readonly version: string }
  | { readonly type: 'ready' | 'recap' | 'scope' | 'undoLast' | 'clearFilter' | 'nextFile' | 'previousFile' | 'nextAnswer' | 'nothingActive' }
  /** Changes a draft that has no block. */
  | { readonly type: 'comment'; readonly threadId: string; readonly comment: string }
  | { readonly type: 'fileDraft'; readonly path: string; readonly threadId: string | null; readonly comment: string }
  | { readonly type: 'approve' | 'withdraw' | 'revert' | 'open' | 'propose'; readonly blockId: string }
  /** `code` may come with lines around the block: so many of the file's lines above and below it. */
  | { readonly type: 'colors'; readonly blockId: string; readonly code: string; readonly above: number; readonly below: number }
  | { readonly type: 'around'; readonly blockId: string; readonly above: number; readonly below: number }
  /** `code` keeps it as a draft; `writeCode` also writes it into the file. */
  | ({ readonly type: 'code' | 'writeCode'; readonly blockId: string; readonly threadId: string | null } & CodeVersion)
  | {
      readonly type: 'draft';
      readonly blockId: string;
      /** Null until the draft has been saved once. */
      readonly threadId: string | null;
      readonly comment: string;
    }
  /** The page names the draft before it is saved, since a block can have more of them. */
  | { readonly type: 'lineDraft'; readonly blockId: string; readonly threadId: string; readonly lines: LineRange; readonly comment: string }
  | {
      readonly type: 'discard' | 'acknowledge' | 'resend' | 'apply' | 'goToCode';
      readonly threadId: string;
    };

export type RaccoonMood = 'search' | 'found' | 'leave' | 'nothing' | 'sleep';

/** What is said while the raccoon sleeps in the place of the empty list. */
export interface RaccoonRest {
  readonly text: string;
  readonly detail: string;
  /** The button that chooses where the review starts, if it is of use. */
  readonly action: string | null;
}

/** Something Racoon did while it read the project. */
export interface RaccoonStep {
  readonly kind: 'compare' | 'files' | 'blocks' | 'approvals';
  readonly text: string;
  /** What it was about, by name. */
  readonly details: readonly string[];
  readonly done: string;
}

/** `full` for what is done once in a while, `quick` for a refresh, `news` for changes that came by themselves. */
export type RaccoonPace = 'full' | 'quick' | 'news';

export type ToRaccoon =
  /** A new show begins; its steps follow, also while the work goes on. */
  | { readonly type: 'start'; readonly pace: RaccoonPace }
  | { readonly type: 'step'; readonly step: RaccoonStep }
  /** `news` is told first, for a while. */
  | { readonly type: 'rest'; readonly rest: RaccoonRest; readonly news: string | null }
  /** The list has something again: tells what, and makes room for it. */
  | { readonly type: 'leave'; readonly text: string; readonly detail: string; readonly found: boolean };

/** `left`: the place is free for the list. */
export interface FromRaccoon { readonly type: 'ready' | 'left' | 'pickScope' }

/** A category in the page where they are edited. */
export interface CategoryView {
  readonly id: string;
  readonly name: string;
  readonly rules: string;
  /** It came with Racoon, and its rules were changed. */
  readonly canReset: boolean;
}

export interface CategoriesState {
  readonly categories: readonly CategoryView[];
  /** Files of the current review, each with its categories and the line of the rule for each. */
  readonly files: readonly { readonly path: string; readonly lines: Readonly<Record<string, number>> }[];
  /** Built-in categories that were deleted. */
  readonly missing: readonly string[];
  /** The last change from the page that is part of this state. */
  readonly seen: number;
}

export type ToCategories =
  | { readonly type: 'categories'; readonly state: CategoriesState }
  /** Opens a category, or asks for the name of a new one. */
  | { readonly type: 'show'; readonly id: string | null };

export type FromCategories =
  | { readonly type: 'ready' }
  | { readonly type: 'rules'; readonly id: string; readonly rules: string; readonly change: number }
  | { readonly type: 'create'; readonly name: string }
  | { readonly type: 'rename'; readonly id: string; readonly name: string }
  | { readonly type: 'move'; readonly id: string; readonly by: 1 | -1 }
  | { readonly type: 'delete' | 'reset' | 'openFile'; readonly id: string }
  | { readonly type: 'restoreDefaults' }
  | { readonly type: 'open'; readonly path: string };

/** One draft in the page where the message is put together. */
export interface RecapItem {
  readonly id: string;
  readonly path: string;
  /** What it is about: the whole file, a whole block with its name, or some lines. */
  readonly subject: string;
  /** The lines, when the subject does not have them. */
  readonly place: string;
  readonly blockId: string | null;
  readonly comment: string;
  /** The user proposes code, or to delete it. */
  readonly hasCode: boolean;
  readonly outside: number;
  readonly own: boolean;
  readonly changed: boolean;
  readonly held: boolean;
  readonly canPropose: boolean;
  /** There is code to go to, not only the comment. */
  readonly canOpen: boolean;
}

export type PartView =
  | { readonly kind: 'heading'; readonly number: number | null; readonly path: string | null; readonly title: string; readonly threadId: string | null }
  | { readonly kind: 'text'; readonly text: string; readonly proposal?: true }
  | { readonly kind: 'intro' | 'comment' | 'closing'; readonly text: string }
  | { readonly kind: 'earlier'; readonly items: readonly string[] }
  | { readonly kind: 'code'; readonly title: string; readonly role: 'change' | 'current' | 'deleted' | 'proposed' | 'outside'; readonly lines: readonly LineView[] }
  | { readonly kind: 'list'; readonly items: readonly { readonly path: string; readonly detail: string }[] };

export interface RecapState {
  readonly error: string | null;
  readonly note: string;
  readonly keepNote: boolean;
  readonly code: boolean;
  readonly verified: boolean;
  readonly reply: boolean;
  readonly items: readonly RecapItem[];
  /** Sent before, without any change since, or with nothing left in the review to tell. */
  readonly unanswered: readonly { readonly id: string; readonly place: string; readonly comment: string; readonly news: string }[];
  readonly toReview: string | null;
  /** Exactly what gets copied; empty when there is nothing to send. */
  readonly message: string;
  /** The same message, to be shown formatted. */
  readonly parts: readonly PartView[];
  /** The same for the drafts that are not in this message. */
  readonly later: readonly PartView[];
  readonly last: {
    readonly at: number;
    readonly count: number;
    readonly text: string;
    readonly canTakeBack: boolean;
  } | null;
}

export type ToRecap =
  | { readonly type: 'recap'; readonly state: RecapState }
  | HintsMessage
  | { readonly type: 'key'; readonly action: KeyAction };

export type FromRecap =
  | FocusMessage
  | { readonly type: 'ready' | 'copy' | 'send' | 'openText' | 'copyLast' | 'takeBack' | 'review' | 'discardAll' }
  | { readonly type: 'comment'; readonly threadId: string; readonly comment: string }
  | { readonly type: 'hold'; readonly threadId: string; readonly held: boolean }
  | { readonly type: 'discard' | 'acknowledge' | 'resend' | 'open' | 'editCode'; readonly threadId: string }
  | { readonly type: 'note'; readonly note: string }
  | { readonly type: 'form'; readonly option: 'code' | 'verified' | 'reply' | 'keepNote'; readonly on: boolean };
