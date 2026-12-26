import type { FileView, PanelState } from '../../shared/protocol.ts';
import { button, h } from '../common/dom.ts';
import { blockCard } from './blockCard.ts';
import { fileCard, loose } from './comments.ts';
import { hasViews, inOld, page, partsOf, post, withKey } from './page.ts';
import { pieceCard } from './pieceCard.ts';
import { press } from './press.ts';
import { hasPreview, oldNote, preview, previewSwitch, viewSelector } from './views.ts';
import { fileDraft, openFileComment } from './writing.ts';

// What is around the cards: the two bars, the messages and the way to the next file.

function clearFilter(key: string): HTMLButtonElement {
  return button('Show all files', () => post({ type: 'clearFilter' }), { key });
}

export function header(current: PanelState, file: FileView | null): HTMLElement {
  const slash = file ? file.path.lastIndexOf('/') : -1;
  const bar = h('div', { class: 'bar' });
  bar.style.width = `${current.total > 0 ? (100 * current.done) / current.total : 0}%`;
  const count = `${current.done} of ${current.total} Ok`;
  const toReview = current.withOk ? '' : ' to review';
  const where = file && [
    current.fileIndex < 0 ? 'Hidden by the filter' : current.fileCount > 1 && `File ${current.fileIndex + 1} of ${current.fileCount}`,
    slash > 0 && file.path.slice(0, slash),
    file.note,
  ].filter(Boolean).join(' · ');
  return h(
    'header',
    {},
    h(
      'div',
      { class: 'row' },
      h('div', { class: 'pager' },
        button('', () => post({ type: 'previousFile' }), {
          key: 'previous', class: 'chevron back', title: withKey(`Previous file${toReview}`, page.hints.previousFile), disabled: !current.hasPrevious,
        }),
        button('', () => post({ type: 'nextFile' }), {
          key: 'next', class: 'chevron', title: withKey(`Next file${toReview}`, page.hints.nextFile), disabled: current.nextFile === null,
        })),
      h('div', { class: 'titles' },
        file && h('h1', { title: file.path }, file.path.slice(slash + 1)),
        where && h('p', { class: 'quiet', title: where }, where)),
      file && hasPreview(file) && previewSwitch(current),
      file && hasViews(file) && viewSelector(current),
      file && (file.canComment || fileDraft(file)) && button('Comment on file', openFileComment, {
        key: 'write-file', shortcut: page.hints.commentFile, class: 'tool', disabled: inOld(),
      }),
      button(current.scope, () => post({ type: 'scope' }), { key: 'scope', class: 'tool menu', title: 'Change where the review starts from' }),
    ),
    inOld() && oldNote(),
    current.total > 0 && h(
      'div',
      { class: 'progress', attributes: {
        role: 'progressbar', 'aria-label': 'Blocks and whole files that are Ok', 'aria-valuetext': count,
        'aria-valuemin': '0', 'aria-valuemax': String(current.total), 'aria-valuenow': String(current.done),
      } },
      bar,
    ),
  );
}

export function footer(current: PanelState): HTMLElement {
  const { drafts } = current;
  return h(
    'footer',
    { class: 'row' },
    h('span', { class: 'count', title: 'Blocks that are Ok. A new or rewritten file counts as one.' }, `${current.done} of ${current.total} Ok`),
    h('span', { class: 'quiet keys' },
      page.hints.previous && h('kbd', {}, page.hints.previous), page.hints.next && h('kbd', {}, page.hints.next),
      ' previous and next block'),
    button('Undo', () => press('undo'), {
      key: 'undo', class: 'link', shortcut: page.hints.undo, title: 'Takes back your last decision, wherever it was', disabled: inOld(),
    }),
    h('span', { class: 'space' }),
    button(
      drafts === 0 ? 'Review and send' : `Review and send ${drafts === 1 ? '1 draft' : `${drafts} drafts`}`,
      () => post({ type: 'recap' }),
      {
        key: 'send', class: 'primary', shortcut: page.hints.recap, disabled: drafts === 0,
        title: drafts === 0 ? 'No drafts yet' : 'Shows the message for the agent before it is copied',
      },
    ),
  );
}

function message(title: string, text: string, action?: HTMLElement): HTMLElement {
  return h('div', { class: 'message' }, h('h2', {}, title), h('p', {}, text), action);
}

export function body(current: PanelState): HTMLElement {
  const { file } = current;
  const main = h('main');
  if (current.error) main.append(h('div', { class: 'warning', attributes: { role: 'alert' } }, current.error));
  const { filter } = current;
  if (!file && filter) {
    main.append(message(`No files in ${filter.label}`, `The filter hides the others${filter.hidden ? `, with ${filter.hidden} not Ok yet` : ''}.`, clearFilter('empty-filter')));
    return main;
  }
  if (!file) {
    main.append(message(
      'Nothing to review',
      'When code in the project changes, the blocks show up here on their own.',
      button('Review recent commits', () => post({ type: 'scope' }), { key: 'empty-scope' }),
    ));
    return main;
  }
  if (current.finished) {
    main.append(h('div', { class: 'finished', attributes: { role: 'status' } }, current.finished));
  } else if (filter && filter.left === 0) {
    main.append(h('div', { class: 'finished row', attributes: { role: 'status' } },
      `✓ Everything in ${filter.label} is Ok.`,
      h('span', { class: 'quiet' }, `The filter hides ${filter.hidden} not Ok yet.`), clearFilter('done-filter')));
  }
  const about = fileCard(file);
  if (about) main.append(about);
  if (file.loose.length > 0) {
    main.append(...file.loose.map(loose));
  }
  if (file.media && !file.whole) {
    main.append(h('section', { class: 'block', attributes: { 'aria-label': 'Preview' } },
      h('div', { class: 'head' }, h('span', { class: 'title' }, 'Preview')), preview(file)));
  }
  const parts = partsOf(file);
  if (parts.length > 0) main.append(pieceCard(parts));
  const present = file.blocks.filter((block) => !block.reverted);
  main.append(...file.blocks.filter((block) => !parts.includes(block)).map((block) =>
    blockCard(block, block.reverted || file.whole ? '' : `${present.indexOf(block) + 1}/${present.length}`)));
  if (current.nextFile !== null) main.append(nextFile(current.nextFile));
  return main;
}

/** After the last block, the way on. */
function nextFile(path: string): HTMLElement {
  return h('div', { class: 'row onward' },
    button(`Next file: ${path.slice(path.lastIndexOf('/') + 1)}`, () => post({ type: 'nextFile' }), {
      key: 'onward', shortcut: page.hints.nextFile, title: path,
    }));
}
