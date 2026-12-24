/** What a shortcut does in our pages, with the command it belongs to. */
export const SHORTCUTS = {
  ok: 'racoon.block.ok',
  comment: 'racoon.block.comment',
  commentFile: 'racoon.commentFile',
  propose: 'racoon.block.propose',
  revert: 'racoon.block.revert',
  open: 'racoon.block.open',
  deleteDraft: 'racoon.block.deleteDraft',
  undo: 'racoon.block.undo',
  next: 'racoon.nextBlock',
  previous: 'racoon.previousBlock',
  nextFile: 'racoon.nextFile',
  previousFile: 'racoon.previousFile',
  recap: 'racoon.recap',
  done: 'racoon.write.propose',
  write: 'racoon.write.file',
  cancel: 'racoon.write.cancel',
  send: 'racoon.send',
  marks: 'racoon.toggleMarks',
  view: 'racoon.nextView',
  preview: 'racoon.togglePreview',
} as const;

export type KeyAction = keyof typeof SHORTCUTS;

/** The keys to show next to what they do; none when the user does not want to see them. */
export type Hints = Readonly<Partial<Record<KeyAction, string>>>;
