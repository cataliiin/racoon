import path from 'node:path';
import * as vscode from 'vscode';
import { fileTree, filesIn, type Folder } from '../core/fileTree.ts';
import type { Block, BlockStatus } from '../core/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { changeOf, listedPaths, placeOf, titleOf } from '../session/viewModel.ts';

export const CHANGES_VIEW_ID = 'racoon.changes';
export const OK_VIEW_ID = 'racoon.ok';

/** What is still to do and what is OK are listed apart. */
export type Part = 'open' | 'ok';

export type Layout = 'tree' | 'list';

export type Node =
  | { readonly kind: 'folder'; readonly path: string; readonly folder: Folder }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'block'; readonly path: string; readonly block: Block };

const STATUS: Record<BlockStatus, { text: string; icon: string; color: string }> = {
  needs_review: { text: 'to review', icon: 'diff-modified', color: 'charts.yellow' },
  draft: { text: 'to send', icon: 'edit', color: 'charts.blue' },
  sent: { text: 'sent', icon: 'comment', color: 'charts.purple' },
  ok: { text: 'OK', icon: 'pass', color: 'charts.green' },
};

/** A square means still to read, and tells the kind of change; a check means done. */
function icon(status: BlockStatus, change: string): vscode.ThemeIcon {
  const { icon: name, color } = STATUS[status];
  const shape = status !== 'needs_review' ? name
    : change === 'new' ? 'diff-added'
    : change === 'deleted' ? 'diff-removed'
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

/** Lists the changed files with their blocks, either the ones to review or the ones that are OK. */
export class ChangesProvider implements vscode.TreeDataProvider<Node> {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.#changed.event;
  #session: ReviewSession | null = null;
  readonly #part: Part;
  #layout: Layout;
  #paths: ReadonlySet<string> = new Set();
  #roots: Node[] = [];
  readonly #parents = new Map<string, Node>();

  constructor(part: Part, layout: Layout) {
    this.#part = part;
    this.#layout = layout;
  }

  setLayout(layout: Layout): void {
    this.#layout = layout;
    this.show(this.#session);
  }

  show(session: ReviewSession | null): void {
    this.#session = session;
    this.#parents.clear();
    const paths = session ? listedPaths(session).filter((file) => this.#lists(session, file)) : [];
    this.#paths = new Set(paths);
    this.#roots = this.#nodes(this.#layout === 'tree' ? fileTree(paths) : paths);
    this.#changed.fire();
  }

  #lists(session: ReviewSession, file: string): boolean {
    const blocks = session.findFile(file)?.blocks ?? [];
    if (blocks.some((block) => this.#holds(session, block))) return true;
    if (this.#part === 'ok') return false;
    // Without a block to read there may still be a comment to send or to look at.
    return blocks.length === 0 || session.looseThreads(file).length > 0 ||
      session.fileThreads(file).some((thread) => thread.state === 'draft');
  }

  #holds(session: ReviewSession, block: Block): boolean {
    return (session.status(block) === 'ok') === (this.#part === 'ok');
  }

  /** Whether the row is in this list; a file can be in both. */
  has(node: Node): boolean {
    const session = this.#session;
    if (!session || node.kind === 'folder') return false;
    if (node.kind === 'file') return this.#paths.has(node.path);
    const block = session.findBlock(node.block.id);
    return block !== undefined && this.#holds(session, block);
  }

  #nodes(items: readonly (Folder | string)[], parent?: Node): Node[] {
    return items.map((item) => {
      const node: Node = typeof item === 'string'
        ? { kind: 'file', path: item }
        : { kind: 'folder', path: item.path, folder: item };
      if (parent) this.#parents.set(`${node.kind}:${node.path}`, parent);
      // Known from the start: a block deep inside can be shown before its folder is opened.
      if (typeof item !== 'string') this.#nodes(item.children, node);
      return node;
    });
  }

  getChildren(node?: Node): Node[] {
    if (!this.#session) return [];
    if (!node) return this.#roots;
    if (node.kind === 'folder') return this.#nodes(node.folder.children, node);
    return node.kind === 'file' ? this.blocksOf(node).map((block) => ({ kind: 'block', path: node.path, block })) : [];
  }

  getParent(node: Node): Node | undefined {
    if (node.kind === 'block') return { kind: 'file', path: node.path };
    return this.#parents.get(`${node.kind}:${node.path}`);
  }

  /** The blocks of this list under a row. */
  blocksOf(node: Node): readonly Block[] {
    if (node.kind === 'block') return [node.block];
    const files = node.kind === 'file' ? [node.path] : filesIn(node.folder);
    const session = this.#session;
    if (!session) return [];
    return files.flatMap((file) => session.findFile(file)?.blocks ?? []).filter((block) => this.#holds(session, block));
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'folder') return this.#folderItem(node);
    return node.kind === 'file' ? this.#fileItem(node.path) : this.#blockItem(node);
  }

  /** "OK", or how much of it is. */
  #okText(files: readonly string[]): { text: string; all: boolean } {
    const session = this.#session!;
    const { done, total } = session.progress(files.flatMap((file) => [...(session.findFile(file)?.blocks ?? [])]));
    return { text: done === total ? 'OK' : `${done} of ${total} OK`, all: done === total };
  }

  #folderItem(node: Node & { kind: 'folder' }): vscode.TreeItem {
    const isOk = this.#part === 'ok';
    const count = this.blocksOf(node).length;
    const ok = this.#okText(filesIn(node.folder));
    const item = new vscode.TreeItem(node.folder.name, vscode.TreeItemCollapsibleState.Expanded);
    item.id = `folder:${node.path}`;
    item.description = isOk ? ok.text : count > 0 ? `${count} left` : '';
    item.tooltip = node.path;
    // With an address, the usual folder icon disappears in icon themes that have none.
    item.iconPath = new vscode.ThemeIcon('symbol-folder');
    item.resourceUri = rowUri(node.path, isOk && ok.all);
    item.contextValue = isOk ? 'folder.ok' : 'folder';
    return item;
  }

  #fileItem(file: string): vscode.TreeItem {
    const session = this.#session!;
    const isOk = this.#part === 'ok';
    const change = session.findFile(file);
    const count = this.blocksOf({ kind: 'file', path: file }).length;
    const ok = this.#okText([file]);
    const loose = isOk ? 0 : session.looseThreads(file).length;
    // Said once, where the file still needs something.
    const comments = isOk && !ok.all ? [] : session.fileThreads(file);
    const drafted = !isOk && comments.some((thread) => thread.state === 'draft');
    const item = new vscode.TreeItem(
      path.posix.basename(file),
      count === 0 ? vscode.TreeItemCollapsibleState.None
      : isOk || change?.generated ? vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.Expanded,
    );
    item.id = `file:${count > 0}:${file}`;
    const folder = path.posix.dirname(file);
    item.description = [
      isOk ? ok.text : count > 0 ? `${count} left` : '',
      drafted ? 'file comment to send' : comments.some((thread) => thread.state === 'sent') ? 'file comment sent' : '',
      loose > 0 ? `${loose} ${loose === 1 ? 'comment' : 'comments'} without a block` : '',
      change?.generated ? 'generated' : '',
      folder === '.' || this.#layout === 'tree' ? '' : folder,
    ].filter(Boolean).join(' · ');
    item.tooltip = file;
    item.iconPath = vscode.ThemeIcon.File;
    item.resourceUri = rowUri(file, isOk && ok.all);
    if (count === 0) item.command = this.#open(file);
    item.contextValue = isOk ? 'file.ok' : !change ? 'file.unlisted' : session.isFileOk(file) ? 'file.done' : 'file';
    return item;
  }

  #blockItem({ path: file, block }: Node & { kind: 'block' }): vscode.TreeItem {
    const status = this.#session!.status(block);
    const { text } = STATUS[status];
    const change = changeOf(block);
    const edited = this.#session!.isOwn(block) ? 'edited by you' : '';
    const item = new vscode.TreeItem(titleOf(block));
    item.id = `block:${block.id}`;
    // The icon tells the status, and most blocks are modified ones.
    item.description = [change !== 'modified' && change, edited].filter(Boolean).join(' · ');
    item.tooltip = [block.label ?? block.note, placeOf(block), change, text, edited].filter(Boolean).join('\n');
    item.accessibilityInformation = { label: `${titleOf(block)}, ${[change, text, edited].filter(Boolean).join(', ')}` };
    item.iconPath = icon(status, change);
    item.contextValue = status === 'ok' ? 'block.ok' : 'block.open';
    item.command = this.#open(file, block.id);
    return item;
  }

  #open(file: string, blockId?: string): vscode.Command {
    return { command: 'racoon.open', title: 'Open', arguments: [file, blockId] };
  }
}
