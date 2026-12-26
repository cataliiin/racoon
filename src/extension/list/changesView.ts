import path from 'node:path';
import * as vscode from 'vscode';
import { fileTree, filesIn, type Folder } from '../../core/util/fileTree.ts';
import { plural } from '../../core/util/plural.ts';
import { isOnePiece } from '../../core/blocks/onePiece.ts';
import { type Block, type BlockStatus, type FileChange, type Thread, wholeBlock } from '../../core/types.ts';
import type { RevertedBlock } from '../../session/reverts.ts';
import type { ReviewSession } from '../../session/session.ts';
import { fileStatus, filterView, isOpen, listedPaths } from '../../session/view/files.ts';
import { changeOf, commentSubject, fileChangeOf, newsAbout, newsText, partOf, placeOf, restHidden, revertWords, sumUp, titleOf } from '../../session/view/words.ts';

export const CHANGES_VIEW_ID = 'racoon.changes';
export const OK_VIEW_ID = 'racoon.ok';
export const IGNORED_VIEW_ID = 'racoon.ignored';

/** What is still to do, what is done and what the user's rules leave out are listed apart. */
export type Part = 'open' | 'ok' | 'ignored';

export type Layout = 'tree' | 'list';

export type Node = { readonly part: Part; readonly path: string } & (
  /** Tells that only some kinds of files are listed. */
  | { readonly kind: 'filter' }
  | { readonly kind: 'folder'; readonly folder: Folder }
  | { readonly kind: 'file' }
  | { readonly kind: 'block'; readonly block: Block }
  /** A comment without a row for its block: the block left the review, or is a part of a new file. */
  | { readonly kind: 'comment'; readonly thread: Thread }
  /** A block whose old code the user put back. */
  | { readonly kind: 'reverted'; readonly item: RevertedBlock }
);

/** A file or a block, in whichever list it is. */
export type Place = { readonly path: string; readonly blockId?: string };

const STATUS: Record<BlockStatus, { text: string; icon: string; color: string }> = {
  needs_review: { text: 'to review', icon: 'diff-modified', color: 'charts.yellow' },
  draft: { text: 'to send', icon: 'edit', color: 'charts.blue' },
  sent: { text: 'sent', icon: 'comment', color: 'charts.purple' },
  ok: { text: 'Ok', icon: 'pass', color: 'charts.green' },
};

const FILE_CHANGE = { added: 'new code', modified: 'modified', deleted: 'deleted code' } as const;

/** A square means still to read, and tells the kind of change; a check means done. */
function icon(status: BlockStatus, change: string): vscode.ThemeIcon {
  const { icon: name, color } = STATUS[status];
  const shape = status !== 'needs_review' ? name
    : change === 'new code' ? 'diff-added'
    : change === 'deleted code' ? 'diff-removed'
    : name;
  return new vscode.ThemeIcon(shape, new vscode.ThemeColor(color));
}

// Rows have addresses of their own, so that only Racoon colors them. Git's green
// for new files would look the same as the green for what is OK.
const SCHEME = 'racoon-row';

function rowUri(file: string, done: boolean): vscode.Uri {
  return vscode.Uri.from({ scheme: SCHEME, path: `/${file}`, query: done ? 'done' : '' });
}

/** Files and folders where everything is OK turn green. */
export const rowColors: vscode.FileDecorationProvider = {
  provideFileDecoration({ scheme, query }) {
    if (scheme !== SCHEME || query !== 'done') return undefined;
    return new vscode.FileDecoration(undefined, undefined, new vscode.ThemeColor('charts.green'));
  },
};

interface List {
  paths: ReadonlySet<string>;
  roots: readonly Node[];
}

/** The changed files with their blocks, in two lists: the ones to review and the ones that are done. */
export class ChangesProvider {
  readonly #changed = new vscode.EventEmitter<void>();
  #session: ReviewSession | null = null;
  #layout: Layout;
  /** The blocks have rows of their own; otherwise the row of a file speaks for them. */
  #withBlocks = true;
  readonly #lists: Record<Part, List> = {
    open: { paths: new Set(), roots: [] }, ok: { paths: new Set(), roots: [] }, ignored: { paths: new Set(), roots: [] },
  };
  readonly #parents = new Map<string, Node>();
  #held = false;

  constructor(layout: Layout) {
    this.#layout = layout;
  }

  /** One of the lists, for its own section of the side bar. */
  list(part: Part): vscode.TreeDataProvider<Node> {
    return {
      onDidChangeTreeData: this.#changed.event,
      getChildren: (node) => (node ? this.#childrenOf(node) : part === 'open' && this.#held ? [] : [...this.#lists[part].roots]),
      getParent: (node) => this.#parentOf(node),
      getTreeItem: (node) => this.#itemOf(node),
    };
  }

  /** Nothing is left to be listed for review. */
  get isEmpty(): boolean {
    return this.#lists.open.roots.length === 0;
  }

  /** Keeps the rows to review off the screen, until they are let go. */
  hold(on: boolean): void {
    if (on === this.#held) return;
    this.#held = on;
    this.#changed.fire();
  }

  setLayout(layout: Layout): void {
    this.#layout = layout;
    this.show(this.#session);
  }

  show(session: ReviewSession | null): void {
    this.#session = session;
    this.#withBlocks = vscode.workspace.getConfiguration('racoon').get('blocksInList', true);
    this.#parents.clear();
    for (const part of ['open', 'ok', 'ignored'] as const) {
      const paths = !session ? []
        : part === 'ignored' ? session.ignored.map((file) => file.path)
        : listedPaths(session).filter((file) => session.isShown(file) && this.#isListed(session, part, file));
      this.#lists[part] = {
        paths: new Set(paths),
        roots: this.#nodes(part, this.#layout === 'tree' ? fileTree(paths) : paths),
      };
    }
    if (session && session.filter.size > 0 && listedPaths(session).length > 0) {
      this.#lists.open = { ...this.#lists.open, roots: [{ kind: 'filter', part: 'open', path: '' }, ...this.#lists.open.roots] };
    }
    this.#changed.fire();
  }

  #isListed(session: ReviewSession, part: Part, file: string): boolean {
    if (part === 'open') return isOpen(session, file);
    const blocks = session.findFile(file)?.blocks ?? [];
    return session.filterOk(blocks, true).length > 0 || session.reverted(file).length > 0;
  }

  /** The row of a file or block; a file can be in both lists, and then the first one counts. */
  find({ path: file, blockId }: Place): Node | null {
    const session = this.#session;
    if (!session || !session.isShown(file)) return null;
    if (blockId === undefined) {
      const part = (['open', 'ok'] as const).find((each) => this.#lists[each].paths.has(file));
      return part ? { kind: 'file', part, path: file } : null;
    }
    const block = session.findBlock(blockId);
    if (block) {
      const part = session.pieceStatus(block) === 'ok' ? 'ok' : 'open';
      if (!this.#withBlocks) return { kind: 'file', part, path: file };
      if (this.#pieceOf(block.path)) {
        const [thread] = session.threadsOf(block);
        return thread && part === 'open' ? { kind: 'comment', part, path: file, thread } : { kind: 'file', part, path: file };
      }
      return this.#wholeOf(block.path) ? { kind: 'file', part, path: block.path } : { kind: 'block', part, path: block.path, block };
    }
    const thread = session.looseThreads(file).find(({ id }) => id === blockId);
    if (thread) return { kind: 'comment', part: 'open', path: file, thread };
    const item = session.reverted(file).find(({ id }) => id === blockId);
    return item ? { kind: 'reverted', part: 'ok', path: file, item } : null;
  }

  #nodes(part: Part, items: readonly (Folder | string)[], parent?: Node): Node[] {
    return items.map((item) => {
      const node: Node = typeof item === 'string'
        ? { kind: 'file', part, path: item }
        : { kind: 'folder', part, path: item.path, folder: item };
      if (parent) this.#parents.set(`${part}:${node.kind}:${node.path}`, parent);
      // Known from the start: a block deep inside can be shown before its folder is opened.
      if (typeof item !== 'string') this.#nodes(part, item.children, node);
      return node;
    });
  }

  #childrenOf(node: Node): Node[] {
    const session = this.#session;
    if (!session) return [];
    const { part, path: file } = node;
    if (node.kind === 'folder') return this.#nodes(part, node.folder.children, node);
    if (node.kind !== 'file' || part === 'ignored') return [];
    const comments = part === 'open' ? this.#commentsOf(file).map((thread): Node => ({ kind: 'comment', part, path: file, thread })) : [];
    if (this.#wholeOf(file)) return comments;
    return [
      ...comments,
      ...(this.#pieceOf(file) || !this.#withBlocks ? [] : this.blocksOf(node)).map((block): Node => ({ kind: 'block', part, path: file, block })),
      ...(part === 'ok' ? session.reverted(file) : []).map((item): Node => ({ kind: 'reverted', part, path: file, item })),
    ];
  }

  #parentOf(node: Node): Node | undefined {
    const { part } = node;
    if (node.kind === 'block' || node.kind === 'reverted' || node.kind === 'comment') return { kind: 'file', part, path: node.path };
    return this.#parents.get(`${part}:${node.kind}:${node.path}`);
  }

  /** The block a file stands for by itself, without a row of its own. */
  #wholeOf(file: string): Block | null {
    const session = this.#session;
    return session && session.reverted(file).length === 0 ? wholeBlock(session.findFile(file)) : null;
  }

  /** A new file, which has a row only for itself. */
  #pieceOf(file: string): FileChange | null {
    const change = this.#session?.findFile(file);
    return change && isOnePiece(change) ? change : null;
  }

  /** The comments with a row of their own: always those without a block, which would not be seen anywhere else. */
  #commentsOf(file: string): readonly Thread[] {
    const session = this.#session!;
    const parts = this.#withBlocks ? this.#pieceOf(file)?.blocks : undefined;
    return [...session.looseThreads(file), ...(parts ?? []).flatMap((block) => session.threadsOf(block))];
  }

  /** The blocks under a row, only those of its list. */
  blocksOf(node: Node): readonly Block[] {
    const session = this.#session;
    if (!session || node.kind === 'reverted' || node.kind === 'filter' || node.kind === 'comment') return [];
    if (node.kind === 'block') return [node.block];
    const files = node.kind === 'file' ? [node.path] : filesIn(node.folder);
    return session.filterOk(files.flatMap((file) => session.findFile(file)?.blocks ?? []), node.part === 'ok');
  }

  #itemOf(node: Node): vscode.TreeItem {
    if (node.part === 'ignored') return this.#ignoredItem(node);
    switch (node.kind) {
      case 'filter': return this.#filterItem();
      case 'folder': return this.#folderItem(node);
      case 'file': return this.#fileItem(node);
      case 'block': return this.#blockItem(node);
      case 'comment': return this.#commentItem(node);
      case 'reverted': return this.#revertedItem(node);
    }
  }

  #filterItem(): vscode.TreeItem {
    const { label, left, hidden } = filterView(this.#session!)!;
    const item = new vscode.TreeItem(label);
    item.id = 'filter';
    item.description = `${left === 0 ? 'all Ok · ' : ''}${restHidden(hidden)}`;
    item.tooltip = `Only these files are listed: ${label}\n${
      hidden === null ? 'Everything in the other files is Ok.' : `Not Ok yet in the other files: ${hidden}`}`;
    item.iconPath = new vscode.ThemeIcon('filter-filled', new vscode.ThemeColor('charts.blue'));
    item.contextValue = 'filter';
    item.command = { command: 'racoon.filter', title: 'Filter Files' };
    return item;
  }

  #ignoredItem(node: Node): vscode.TreeItem {
    const isFolder = node.kind === 'folder';
    const { Collapsed, None } = vscode.TreeItemCollapsibleState;
    const item = new vscode.TreeItem(
      isFolder ? node.folder.name : path.posix.basename(node.path), isFolder ? Collapsed : None,
    );
    item.id = `ignored:${node.kind}:${node.path}`;
    const folder = path.posix.dirname(node.path);
    item.description = isFolder ? String(filesIn(node.folder).length)
      : folder === '.' || this.#layout === 'tree' ? '' : folder;
    item.tooltip = node.path;
    item.iconPath = isFolder ? new vscode.ThemeIcon('symbol-folder') : vscode.ThemeIcon.File;
    item.resourceUri = rowUri(node.path, false);
    item.contextValue = `${node.kind}.ignored`;
    if (!isFolder) item.command = { command: 'racoon.openIgnored', title: 'Show Changes', arguments: [node] };
    return item;
  }

  /** What is Ok, when the rest is still in the other list. */
  #partly(files: readonly string[]): string {
    const session = this.#session!;
    const { done, total } = session.progress(files.flatMap((file) => session.findFile(file)?.blocks ?? []));
    const reverted = files.reduce((sum, file) => sum + session.reverted(file).length, 0);
    return done === total ? '' : files.length > 1 ? 'partly Ok' : `${done + reverted} of ${plural(total + reverted, 'block')}`;
  }

  #folderItem(node: Node & { kind: 'folder' }): vscode.TreeItem {
    const isOk = node.part === 'ok';
    const partly = isOk ? this.#partly(filesIn(node.folder)) : '';
    const item = new vscode.TreeItem(node.folder.name, vscode.TreeItemCollapsibleState.Expanded);
    item.id = `${node.part}:folder:${node.path}`;
    item.description = isOk ? partly : plural(filesIn(node.folder).length, 'file');
    item.tooltip = node.path;
    // With an address, the usual folder icon disappears in icon themes that have none.
    item.iconPath = new vscode.ThemeIcon('symbol-folder');
    item.resourceUri = rowUri(node.path, isOk && partly === '');
    item.contextValue = isOk ? 'folder.ok' : 'folder';
    return item;
  }

  #fileItem(node: Node & { kind: 'file' }): vscode.TreeItem {
    const { path: file, part } = node;
    const session = this.#session!;
    const isOk = part === 'ok';
    const change = session.findFile(file);
    const bare = !this.#withBlocks;
    const listed = this.blocksOf(node);
    const count = listed.length;
    const reverted = isOk ? session.reverted(file).length : 0;
    const partly = isOk ? this.#partly([file]) : '';
    const loose = isOk ? 0 : this.#commentsOf(file).length;
    // Said once, where the file still needs something.
    const comments = isOk && partly ? [] : session.fileThreads(file);
    const drafted = !isOk && comments.some((thread) => thread.state === 'draft');
    const whole = this.#wholeOf(file);
    const status = whole && session.status(whole);
    const piece = this.#pieceOf(file)?.blocks;
    const partsLeft = piece?.filter((block) => session.status(block) !== 'ok') ?? [];
    const rows = loose + (whole ? 0 : piece || bare ? reverted : count + reverted);
    const item = new vscode.TreeItem(
      path.posix.basename(file),
      rows === 0 ? vscode.TreeItemCollapsibleState.None
      : isOk || change?.generated ? vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.Expanded,
    );
    item.id = `${part}:file:${rows > 0}:${file}`;
    const folder = path.posix.dirname(file);
    const about = [
      !isOk && change && (whole || (piece && !bare)) ? newsAbout(session, change.blocks) : '',
      change ? fileChangeOf(change) : 'no changes now',
      status === 'draft' || status === 'sent' ? STATUS[status].text : '',
      piece && !isOk && partsLeft.length < piece.length ? `${plural(partsLeft.length, 'block')} left` : '',
      whole || piece || change?.status === 'deleted' ? '' : isOk ? partly
      : count === 0 ? '' : count < change!.blocks.length ? `${count} of ${plural(change!.blocks.length, 'block')} left` : plural(count, 'block'),
      bare && !isOk && !whole ? sumUp(session, listed) : '',
      drafted ? 'comment on file not sent' : comments.some((thread) => thread.state === 'sent') ? 'comment on file sent' : '',
      change?.generated ? 'generated' : '',
      !isOk && session.isKeptForComments(file) ? 'not ignored yet, has comments' : '',
    ].filter(Boolean);
    item.description = [...about, folder === '.' || this.#layout === 'tree' ? '' : folder].filter(Boolean).join(' · ');
    item.tooltip = whole ? [file, whole.note, STATUS[status!].text].filter(Boolean).join('\n') : file;
    item.iconPath = vscode.ThemeIcon.File;
    if (bare) {
      const waits = isOk ? 'ok' : fileStatus(session, file);
      const { text } = STATUS[waits];
      item.iconPath = icon(waits, FILE_CHANGE[change?.status ?? 'modified']);
      // The row may be too narrow for all of it.
      if (!whole) item.tooltip = [file, text, ...about].join('\n');
      item.accessibilityInformation = { label: [path.posix.basename(file), text, ...about].join(', ') };
    }
    item.resourceUri = rowUri(file, isOk && partly === '');
    const first = whole ?? partsLeft[0] ?? piece?.[0] ?? (bare ? listed[0] ?? (isOk ? session.reverted(file)[0] : undefined) : undefined);
    if (rows === 0 || whole || piece || bare) item.command = this.#open(file, first?.id);
    item.contextValue = isOk ? (count > 0 ? 'file.ok' : session.reverted(file).some(({ kind }) => kind === 'deleted') ? 'file.gone' : 'file.reverted')
      : !change ? 'file.unlisted' : session.isFileOk(file) ? 'file.done' : 'file';
    return item;
  }

  #blockItem({ path: file, block }: Node & { kind: 'block' }): vscode.TreeItem {
    const session = this.#session!;
    const status = session.status(block);
    const { text } = STATUS[status];
    const change = changeOf(block);
    const edited = session.isOwn(block) ? 'edited by you' : '';
    const news = newsText(session.newsOf(block));
    const item = new vscode.TreeItem(titleOf(block));
    item.id = `block:${block.id}`;
    // The icon tells the status, and most blocks are modified ones.
    // Why it is back says more than what kind of change it is, and there is little room.
    item.description = [partOf(block), news || (change !== 'modified' && change), edited].filter(Boolean).join(' · ');
    item.tooltip = [block.label ?? block.note, partOf(block), placeOf(block), change, text, news, edited].filter(Boolean).join('\n');
    item.accessibilityInformation = { label: `${titleOf(block)}, ${[partOf(block), change, text, news, edited].filter(Boolean).join(', ')}` };
    item.iconPath = icon(status, change);
    item.contextValue = status === 'ok' ? 'block.ok' : `block.open${session.canRevert(block) ? `.${session.isOwn(block) ? 'own' : 'change'}` : ''}`;
    item.command = this.#open(file, block.id);
    return item;
  }

  #commentItem({ path: file, thread }: Node & { kind: 'comment' }): vscode.TreeItem {
    const { text, icon: name, color } = STATUS[thread.state];
    const comment = thread.comment.trim() || 'Your proposed code';
    const block = this.#session!.blockOf(thread);
    const subject = commentSubject(this.#session!, thread);
    const news = !block ? this.#session!.whereabouts(thread)?.shown ?? ''
      : thread.state === 'sent' && this.#session!.isTouched(thread) ? 'changed after your comment' : '';
    const about = [subject, news].filter(Boolean).join(' · ');
    const [first = ''] = comment.split('\n');
    const item = new vscode.TreeItem(first.length > 28 ? `${first.slice(0, 28).trimEnd()}…` : first);
    item.id = `comment:${thread.id}`;
    // There is little room, and without a block what became of the code matters more.
    item.description = block ? about : news;
    item.tooltip = [comment, '', about, text].join('\n');
    item.accessibilityInformation = { label: `Comment, ${text}: ${first}, ${about}` };
    item.iconPath = new vscode.ThemeIcon(name, new vscode.ThemeColor(color));
    item.contextValue = `comment.${thread.state}`;
    item.command = this.#open(file, block && !thread.lines ? block.id : thread.id);
    return item;
  }

  #revertedItem({ path: file, item: { id, block, own } }: Node & { kind: 'reverted' }): vscode.TreeItem {
    const done = revertWords(own).done.toLowerCase();
    const item = new vscode.TreeItem(titleOf(block));
    item.id = `reverted:${id}`;
    item.description = done;
    item.tooltip = `${titleOf(block)}\n${done}`;
    item.iconPath = new vscode.ThemeIcon('discard', new vscode.ThemeColor('charts.green'));
    item.contextValue = 'reverted';
    item.command = this.#open(file, id);
    return item;
  }

  #open(file: string, blockId?: string): vscode.Command {
    return { command: 'racoon.open', title: 'Open', arguments: [file, blockId] };
  }
}
