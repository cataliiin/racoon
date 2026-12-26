import { isOnePiece } from '../../core/blocks/onePiece.ts';
import { type MediaKind, mediaType } from '../../core/formats/media.ts';
import { changedLines, chosenLines } from '../../core/review/message.ts';
import { type Anchor, type Block, type FileChange, type Thread, wholeBlock } from '../../core/types.ts';
import { plural } from '../../core/util/plural.ts';
import type { News, ReviewSession } from '../session.ts';

const CHANGE = { added: 'new code', modified: 'modified', removed: 'deleted code' } as const;

export function placeOf(block: Block): string {
  if (block.kind === 'meta') return '';
  const length = block.part?.lines;
  // An 80-line function, an 11-line one.
  const whole = length === undefined ? '' : ` of ${/^8|^1[18]$/.test(String(length)) ? 'an' : 'a'} ${length}-line function`;
  return `${changedLines(block)}${whole}`;
}

const MEDIA_TITLES: Record<MediaKind | 'other', string> = { image: 'Image', audio: 'Audio', video: 'Video', font: 'Font', archive: 'Archive', other: 'File' };

/** Tells apart the blocks of one long function, which all have its name; empty for all others. */
export function partOf({ part }: Block): string {
  return part && part.count > 1 ? `change ${part.index} of ${part.count}` : '';
}

export function titleOf(block: Block): string {
  if (block.kind === 'meta' && !block.label) return MEDIA_TITLES[mediaType(block.path)?.kind ?? 'other'];
  if (block.label) return block.label;
  const place = placeOf(block);
  return place.charAt(0).toUpperCase() + place.slice(1);
}

/** What a comment is about, in the same words wherever the comment is shown. */
export function subjectOf(about: Block | Anchor): string {
  // An image, or a file that was only renamed, has nothing smaller to talk about.
  if (about.kind === 'file' || (about.kind === 'meta' && !about.label)) return 'Whole file';
  return `Whole block · ${about.label ?? changedLines(about)}`;
}

/** The same for a comment: about its block as it is now, or as it was when last seen. */
export function commentSubject(session: ReviewSession, thread: Thread): string {
  const { track } = thread;
  const block = session.blockOf(thread);
  if (thread.lines) {
    const place = session.linesOf(thread);
    const { side, start, code: { length: count } } = thread.lines;
    if (place && place.count > 0) return [sentence(chosenLines(place)), track.label].filter(Boolean).join(' · ');
    const was = `was on ${chosenLines({ side, start, count })}`;
    return block ? `${subjectOf(block)} · ${was}` : [sentence(was), track.label].filter(Boolean).join(' · ');
  }
  // Without a block, its old line numbers would only mislead.
  return !block && track.kind === 'code' && !track.label ? 'Whole block' : subjectOf(block ?? track);
}

export function changeOf(block: Block): string {
  return CHANGE[block.change];
}

interface RevertWords { readonly action: string; readonly done: string; readonly undo: string }

// The code may be anyone's, the user's too, so the words are about the change itself.
const REVERT: RevertWords = {
  action: 'Revert change', done: 'Change reverted', undo: 'Bring change back',
};
const REVERT_OWN: RevertWords = {
  action: 'Revert all, my edit too', done: 'All reverted', undo: 'Bring all back',
};

/** What putting the old code back is called for a block, before and after. */
export function revertWords(own: boolean): RevertWords {
  return own ? REVERT_OWN : REVERT;
}

/** What a file that is read as a whole is called, and what taking its change back is called. */
export function pieceWords(file: FileChange): { readonly name: string; readonly action: string; readonly done: string } {
  return file.status === 'added' ? { name: 'New file', action: 'Delete file', done: 'File deleted' }
    : { name: 'Rewritten file', action: 'Revert file', done: 'File reverted' };
}

/** The way VS Code writes the names of commands. */
export function titleCase(text: string): string {
  return text.replace(/(^| )\p{L}/gu, (letter) => letter.toUpperCase());
}

/** Why a block is back in the review; empty when it is not. */
export function newsText(news: News | null): string {
  return news === null ? '' : news.after === 'comment' ? 'changed after your comment' : 'changed after Ok';
}

/** The way it starts a line of its own. */
export function sentence(text: string): string {
  return text && `${text[0]!.toUpperCase()}${text.slice(1)}`;
}

/** The same for all that is decided together: an answer to a comment counts more than the rest. */
export function newsAbout(session: ReviewSession, blocks: readonly Block[]): string {
  const found = blocks.map((block) => session.newsOf(block)).filter((news) => news !== null);
  return newsText(found.find(({ after }) => after === 'comment') ?? found[0] ?? null);
}

/** What the rows of some blocks would say, for a list without them. */
export function sumUp(session: ReviewSession, blocks: readonly Block[]): string {
  const news = blocks.map((block) => session.newsOf(block)).filter((each) => each !== null);
  const threads = blocks.flatMap((block) => session.threadsOf(block));
  const drafts = threads.filter((thread) => thread.state === 'draft').length;
  const waiting = threads.filter((thread) => thread.state === 'sent' && !session.changedSince(thread)).length;
  return [
    ...(['comment', 'ok'] as const).map((after) => {
      const same = news.filter((each) => each.after === after);
      return same.length > 0 && `${same.length} ${newsText(same[0]!)}`;
    }),
    drafts > 0 && plural(drafts, 'draft'),
    waiting > 0 && `${waiting} sent`,
  ].filter(Boolean).join(' · ');
}

/** The open requests of the last messages, in a few words; null when there are none. */
export function requestsText(session: ReviewSession): string | null {
  const { changed, total } = session.requests;
  return total === 0 ? null : `${changed} of ${plural(total, 'open request')} changed`;
}

/** How much there is among some blocks: a file that is decided as a whole is a file, not a block. */
export function amountOf(session: ReviewSession, blocks: readonly Block[]): string {
  const files = new Set<string>();
  let count = 0;
  for (const block of blocks) {
    const file = session.findFile(block.path);
    if (file && (isOnePiece(file) || wholeBlock(file))) files.add(block.path);
    else count += 1;
  }
  return [count > 0 && plural(count, 'block'), files.size > 0 && plural(files.size, 'file')].filter(Boolean).join(' and ') || '0 blocks';
}

/** What happened to a file as a whole; empty when only some of its lines changed. */
export function fileChangeOf(file: FileChange): string {
  if (isOnePiece(file)) return pieceWords(file).name.toLowerCase();
  const whole = wholeBlock(file);
  if (!whole) return file.status === 'added' ? 'new file' : file.status === 'deleted' ? 'deleted file' : file.oldPath ? 'renamed' : '';
  if (file.oldPath) return 'renamed';
  const kind = titleOf(whole).toLowerCase();
  if (file.status === 'modified' && kind === 'file' && whole.note?.startsWith('Permissions')) return 'permissions changed';
  return `${{ added: 'new', deleted: 'deleted', modified: 'changed' }[file.status]} ${kind}`;
}

export function restHidden(hidden: string | null): string {
  return hidden === null ? 'the rest is Ok' : `${hidden} hidden`;
}

/** Said once every block is Ok; null before that. */
export function finishedText(session: ReviewSession): string | null {
  const { done, total } = session.progress();
  if (total === 0 || done < total) return null;
  // On blocks there can be none: they would not be Ok.
  const left = session.looseThreads().length + session.fileThreads().filter((thread) => thread.state === 'draft').length;
  return left === 0 ? '✓ Everything is Ok.' : `✓ All code is Ok · ${plural(left, 'comment')} left`;
}
