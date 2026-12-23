import path from 'node:path';
import * as vscode from 'vscode';
import { fileTree, filesIn, type Folder } from '../core/fileTree.ts';
import type { Block, BlockStatus } from '../core/types.ts';
import type { ReviewSession } from '../session/session.ts';
import { changeOf, listedPaths, placeOf, titleOf } from '../session/viewModel.ts';

export const CHANGES_VIEW_ID = 'racoon.changes';

export type Layout = 'tree' | 'list';

export type Node =
  | { readonly kind: 'folder'; readonly path: string; readonly folder: Folder }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'block'; readonly path: string; readonly block: Block };

const STATUS: Record<BlockStatus, { text: string; icon: string; color: string }> = {
  needs_review: { text: 'to review', icon: 'circle-filled', color: 'charts.yellow' },
  draft: { text: 'to send', icon: 'edit', color: 'charts.blue' },
  sent: { text: 'sent', icon: 'comment', color: 'charts.purple' },
  ok: { text: 'OK', icon: 'pass', color: 'charts.green' },
};

function icon(status: BlockStatus): vscode.ThemeIcon {
  const { icon: name, color } = STATUS[status];
  return new vscode.ThemeIcon(name, new vscode.ThemeColor(color));
}

/** Lists the changed files with their blocks. */
export class ChangesProvider implements vscode.TreeDataProvider<Node> {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.#changed.event;
  #session: ReviewSession | null = null;
  #layout: Layout;
  #roots: Node[] = [];
  readonly #parents = new Map<string, Node>();

  constructor(layout: Layout) {
    this.#layout = layout;
  }

  setLayout(layout: Layout): void {
    this.#layout = layout;
    this.show(this.#session);
  }

  show(session: ReviewSession | null): void {
    this.#session = session;
    this.#parents.clear();
    const paths = session ? listedPaths(session) : [];
    this.#roots = this.#nodes(this.#layout === 'tree' ? fileTree(paths) : paths);
    this.#changed.fire();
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

  /** Every block under a row of the list. */
  blocksOf(node: Node): readonly Block[] {
    if (node.kind === 'block') return [node.block];
    const files = node.kind === 'file' ? [node.path] : filesIn(node.folder);
    return files.flatMap((file) => this.#session?.findFile(file)?.blocks ?? []);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'folder') return this.#folderItem(node);
    return node.kind === 'file' ? this.#fileItem(node.path) : this.#blockItem(node);
  }

  #folderItem(node: Node & { kind: 'folder' }): vscode.TreeItem {
    const { done, total } = this.#session!.progress([...this.blocksOf(node)]);
    const finished = done === total;
    const item = new vscode.TreeItem(
      node.folder.name,
      finished ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
    );
    item.id = `folder:${finished}:${node.path}`;
    item.description = total === 0 ? '' : finished ? 'verified' : `${total - done} left`;
    item.tooltip = node.path;
    item.iconPath = finished && total > 0 ? icon('ok') : vscode.ThemeIcon.Folder;
    item.contextValue = finished ? 'folder.done' : 'folder';
    return item;
  }

  #fileItem(file: string): vscode.TreeItem {
    const session = this.#session!;
    const change = session.findFile(file);
    const { done, total } = session.progress([...(change?.blocks ?? [])]);
    const loose = session.looseThreads(file).length;
    const comments = session.fileThreads(file);
    const drafted = comments.some((thread) => thread.state === 'draft');
    const finished = done === total && loose === 0 && !drafted;
    const item = new vscode.TreeItem(
      path.posix.basename(file),
      total === 0 ? vscode.TreeItemCollapsibleState.None
      : finished || change?.generated ? vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.Expanded,
    );
    // A new id lets a finished file fold on its own.
    item.id = `file:${finished}:${file}`;
    const folder = path.posix.dirname(file);
    item.description = [
      total === 0 ? '' : finished ? 'verified' : `${total - done} left`,
      drafted ? 'file comment to send' : comments.length > 0 ? 'file comment sent' : '',
      loose > 0 ? `${loose} ${loose === 1 ? 'comment' : 'comments'} without a block` : '',
      change?.generated ? 'generated' : '',
      folder === '.' || this.#layout === 'tree' ? '' : folder,
    ].filter(Boolean).join(' · ');
    item.tooltip = file;
    item.iconPath = finished ? icon('ok') : vscode.ThemeIcon.File;
    if (!finished) item.resourceUri = vscode.Uri.file(path.join(session.repository.root, file));
    if (total === 0) item.command = this.#open(file);
    item.contextValue = !change ? 'file.unlisted' : done === total ? 'file.done' : 'file';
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
    item.iconPath = icon(status);
    item.contextValue = status === 'ok' ? 'block.ok' : 'block.open';
    item.command = this.#open(file, block.id);
    return item;
  }

  #open(file: string, blockId?: string): vscode.Command {
    return { command: 'racoon.open', title: 'Open', arguments: [file, blockId] };
  }
}
