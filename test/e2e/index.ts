import { proposalLines } from '../../src/session/view/lines.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import type { RacoonApi } from '../../src/extension/extension.ts';

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
const order = path.join(root, 'order.ts');
let api: RacoonApi;

function statuses(): string[] {
  const session = api.session()!;
  return session.snapshot.files.flatMap((file) =>
    file.blocks.map((block) => `${block.label}:${session.status(block)}`),
  );
}

function blockId(label: string): string {
  return api.session()!.snapshot.files.flatMap((file) => file.blocks).find((b) => b.label === label)!.id;
}

/** A returned text is the reason why the test was skipped. */
const tests: Record<string, () => Promise<string | void>> = {
  'the list shows every change, new files included': async () => {
    const extension = vscode.extensions.getExtension<RacoonApi>('cataliiin.racoon');
    assert.ok(extension, 'extension not found');
    await until(() => extension.isActive, 'the extension starts on its own');
    api = extension.exports;
    await api.started;
    assert.equal(api.changesView.visible, false);
    assert.equal(api.changesView.badge?.value, 3, 'the icon has its number before the list is opened');
    await vscode.commands.executeCommand('racoon.changes.focus');
    await until(() => api.changesView.visible, 'the list is visible');
    assert.deepEqual(statuses(), [
      'calcTotal():needs_review', 'saveOrder():needs_review', 'validate():needs_review',
    ]);
    assert.equal(api.changesView.badge?.value, 3);
  },

  'the review page loads under its content security policy': async () => {
    await api.panel.open('order.ts');
    await until(() => api.panel.ready, 'the page script has started');
  },

  'after Ok, an edit on disk brings back only the changed block': async () => {
    const session = api.session()!;
    session.approve(blockId('calcTotal()'));
    session.approve(blockId('saveOrder()'));
    const [first, second] = readFileSync(order, 'utf8').split('export function saveOrder');
    writeFileSync(order, `${first}export function saveOrder${second!.replace('changed', 'agent')}`);
    await until(() => statuses()[1] === 'saveOrder():needs_review', 'the edit is noticed');
    assert.deepEqual(statuses(), ['calcTotal():ok', 'saveOrder():needs_review', 'validate():needs_review']);
  },

  'in the editor, blocks have actions and Ok goes to the next one': async () => {
    const session = api.session()!;
    await vscode.commands.executeCommand('racoon.useEditor');
    const active = () => vscode.window.activeTextEditor;
    await until(() => active()?.document.uri.fsPath.endsWith('order.ts') ?? false, 'the file is open');
    await vscode.commands.executeCommand('racoon.block.undo', blockId('calcTotal()'));
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
      'vscode.executeCodeLensProvider', active()!.document.uri,
    );
    const titles = lenses.map((lens) => lens.command!.title);
    assert.deepEqual(titles, [
      '$(arrow-up)', '$(arrow-down)', '1/2', 'Ok', 'Comment on Block', 'Propose Code', 'Revert Change',
      '$(arrow-up)', '$(arrow-down)', '2/2 · Changed after Ok', 'Ok', 'Comment on Block', 'Propose Code', 'Revert Change',
    ]);
    // The arrows start from their block, not from the cursor.
    active()!.selection = new vscode.Selection(5, 0, 5, 0);
    await vscode.commands.executeCommand('racoon.previousBlock', blockId('saveOrder()'));
    assert.equal(api.editors.target(undefined)?.label, 'calcTotal()');
    active()!.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('racoon.nextBlock', blockId('calcTotal()'));
    assert.equal(api.editors.target(undefined)?.label, 'saveOrder()');
    active()!.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand('racoon.block.ok');
    assert.equal(session.status(session.findBlock(blockId('calcTotal()'))!), 'ok');
    assert.equal(api.editors.target(undefined)?.label, 'saveOrder()', 'the cursor is in the next block');
    await vscode.commands.executeCommand('racoon.block.propose', blockId('calcTotal()'));
    assert.equal(api.edits.active, false, 'what is Ok is not up for changes');
    await vscode.commands.executeCommand('racoon.nextBlock');
    assert.ok(active()!.document.uri.fsPath.endsWith('validate.ts'), 'goes on in the next file');
    await vscode.commands.executeCommand('racoon.previousBlock');
    assert.equal(api.editors.target(undefined)?.label, 'saveOrder()');
  },

  'the list highlights the block being read': async () => {
    const selected = () => {
      const [node] = api.changesView.selection;
      return node?.kind === 'block' ? node.block.label : node?.path;
    };
    const session = api.session()!;
    session.withdrawApproval(blockId('calcTotal()'));
    await vscode.commands.executeCommand('racoon.changes.focus');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await until(() => selected() === 'saveOrder()', 'the block at the cursor is selected');
    await vscode.commands.executeCommand('racoon.previousBlock');
    await until(() => selected() === 'calcTotal()', 'it follows the shortcuts');
    assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath.endsWith('order.ts'), true, 'the editor keeps the focus');
    await api.panel.open('validate.ts', blockId('validate()'));
    await until(() => selected() === 'validate.ts', 'it follows the panel too, where a new file is one row');
    await vscode.window.showTextDocument(vscode.Uri.file(order));
    await until(() => selected() === 'calcTotal()', 'and the editor again');

    // What is OK moves to its own section, which is only opened by the user.
    const inOk = () => {
      const [node] = api.okView.selection;
      return node?.kind === 'block' && node.part === 'ok' && node.block.label === 'calcTotal()';
    };
    session.approve(blockId('calcTotal()'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(inOk(), false, 'the section stays folded');
    await vscode.commands.executeCommand('racoon.ok.focus');
    await until(() => api.okView.visible, 'the Ok section is open');
    await until(inOk, 'the block is shown in the Ok section');
    session.withdrawApproval(blockId('calcTotal()'));
    await until(() => selected() === 'calcTotal()', 'the block is back in the first list');
    session.approve(blockId('calcTotal()'));
    await vscode.window.showTextDocument(vscode.Uri.file(order));
    await vscode.commands.executeCommand('racoon.nextBlock');
  },

  'the list can show only files, which speak for their blocks': async () => {
    const session = api.session()!;
    const settings = () => vscode.workspace.getConfiguration('racoon');
    const list = (part: 'open' | 'ok') => api.provider.list(part);
    const rowOf = (blockId: string) => {
      const node = api.provider.find({ path: 'order.ts', blockId })!;
      return { node, item: list(node.part as 'open' | 'ok').getTreeItem(node) as vscode.TreeItem };
    };
    const childrenOf = (blockId: string) => {
      const { node } = rowOf(blockId);
      return (list(node.part as 'open' | 'ok').getChildren(node) as { kind: string }[]).map(({ kind }) => kind);
    };
    const before = statuses();
    assert.equal(settings().get('blocksInList'), true, 'the blocks are listed until the user hides them');
    assert.equal(rowOf(blockId('saveOrder()')).node.kind, 'block');

    await vscode.commands.executeCommand('racoon.hideBlocksInList');
    try {
      assert.equal(settings().get('blocksInList'), false);
      const { node, item } = rowOf(blockId('saveOrder()'));
      assert.deepEqual([node.kind, node.part], ['file', 'open']);
      assert.match(String(item.description), /^1 of 2 blocks left/);
      assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
      assert.equal((item.iconPath as vscode.ThemeIcon).id, 'diff-modified');
      assert.deepEqual(childrenOf(blockId('saveOrder()')), []);
      const ok = rowOf(blockId('calcTotal()'));
      assert.deepEqual([ok.node.kind, ok.node.part, (ok.item.iconPath as vscode.ThemeIcon).id], ['file', 'ok', 'pass']);

      // A click goes to the first block that is not Ok, and the list stays at its file.
      await vscode.commands.executeCommand('racoon.changes.focus');
      await vscode.commands.executeCommand(item.command!.command, ...item.command!.arguments!);
      assert.equal(api.editors.target(undefined)?.label, 'saveOrder()');
      const selected = () => api.changesView.selection[0];
      await until(() => selected()?.kind === 'file' && selected()?.path === 'order.ts', 'the file is selected');
      await vscode.commands.executeCommand('racoon.nextBlock');
      await until(() => selected()?.path === 'validate.ts', 'the next block selects its own file');

      session.saveComment(blockId('saveOrder()'), 'why?');
      const drafted = rowOf(blockId('saveOrder()')).item;
      assert.match(String(drafted.description), /1 draft/);
      assert.equal((drafted.iconPath as vscode.ThemeIcon).id, 'edit');
      session.discard(session.drafts[0]!.id);

      // What was taken out of the file can still be brought back.
      const code = readFileSync(order, 'utf8');
      const reverted = blockId('saveOrder()');
      await session.revert(reverted);
      assert.deepEqual(childrenOf(blockId('calcTotal()')), ['reverted']);
      await session.undoRevert(session.reverted('order.ts')[0]!.id);
      assert.equal(readFileSync(order, 'utf8'), code);
    } finally {
      await vscode.commands.executeCommand('racoon.showBlocksInList');
    }
    assert.equal(rowOf(blockId('saveOrder()')).node.kind, 'block', 'the blocks are back');
    assert.deepEqual(statuses(), before);
    await vscode.window.showTextDocument(vscode.Uri.file(order));
    await vscode.commands.executeCommand('racoon.nextBlock');
  },

  'a file opens over the panel, or beside it when the user prefers so': async () => {
    const settings = vscode.workspace.getConfiguration('racoon');
    const openFromPanel = async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await api.panel.open('order.ts', blockId('saveOrder()'));
      await until(() => api.panel.ready, 'the panel is loaded');
      // The page needs a moment to know which block is active.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await vscode.commands.executeCommand('racoon.block.open');
      await until(() => vscode.window.activeTextEditor?.document.uri.fsPath.endsWith('order.ts') === true, 'the file is open');
      return vscode.window.tabGroups.all.length;
    };
    assert.equal(await openFromPanel(), 1);
    await settings.update('openInEditor', 'beside', vscode.ConfigurationTarget.Global);
    try {
      assert.equal(await openFromPanel(), 2);
    } finally {
      await settings.update('openInEditor', undefined, vscode.ConfigurationTarget.Global);
    }
  },

  'the way code is shown is remembered': async () => {
    const chosen = () => vscode.workspace.getConfiguration('racoon').get('codeView');
    await api.panel.open('order.ts', blockId('saveOrder()'));
    await until(() => api.panel.ready, 'the panel is loaded');
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      for (const view of ['sideBySide', 'new']) {
        await vscode.commands.executeCommand('racoon.nextView');
        await until(() => chosen() === view, `the panel shows ${view}`);
      }
      // The old code is only a look back.
      await vscode.commands.executeCommand('racoon.nextView');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(chosen(), 'new');
      await vscode.commands.executeCommand('racoon.nextView');
      await until(() => chosen() === 'changes', 'the panel shows changes');
    } finally {
      await vscode.workspace.getConfiguration('racoon').update('codeView', undefined, vscode.ConfigurationTarget.Global);
    }
  },

  'Markdown files have a preview in every view, remembered apart from it': async () => {
    const settings = () => vscode.workspace.getConfiguration('racoon');
    const notes = path.join(root, 'notes.md');
    writeFileSync(notes, '# Notes\n');
    try {
      await until(() => api.session()!.findFile('notes.md') !== undefined, 'the file is noticed');
      await api.panel.open('notes.md');
      await settings().update('codeView', 'sideBySide', vscode.ConfigurationTarget.Global);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(settings().get('previewMarkdown'), true, 'on from the start');
      await vscode.commands.executeCommand('racoon.togglePreview');
      await until(() => settings().get('previewMarkdown') === false, 'the preview is off');
      assert.equal(settings().get('codeView'), 'sideBySide');
      await vscode.commands.executeCommand('racoon.togglePreview');
      await until(() => settings().get('previewMarkdown') === true, 'the preview is on');
      // A new file has only one version to show.
      await api.panel.open('order.ts');
      await new Promise((resolve) => setTimeout(resolve, 500));
      await vscode.commands.executeCommand('racoon.nextView');
      await until(() => settings().get('codeView') === 'new', 'the view changes on its own');
      assert.equal(settings().get('previewMarkdown'), true);
    } finally {
      rmSync(notes);
      for (const name of ['codeView', 'previewMarkdown']) await settings().update(name, undefined, vscode.ConfigurationTarget.Global);
    }
    await until(() => api.session()!.findFile('notes.md') === undefined, 'the file is gone');
  },

  'files opened by the user stay clean, unless they prefer otherwise': async () => {
    const settings = () => vscode.workspace.getConfiguration('racoon');
    const uri = vscode.Uri.file(order);
    const lenses = async () =>
      (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)).length;
    const close = () => vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await close();
    await until(() => !api.editors.isMarked(uri), 'the file starts clean');
    await vscode.window.showTextDocument(uri);
    assert.equal(await lenses(), 0);
    assert.equal(api.editors.target(undefined), undefined, 'commands leave the file alone');

    // Opened from Racoon, the same file has its blocks, until its tab is closed.
    const block = api.session()!.findBlock(blockId('saveOrder()'))!;
    await api.editors.open(block);
    assert.ok(await lenses() > 0);
    assert.equal(api.editors.target(undefined)?.id, block.id);
    await close();
    await until(() => !api.editors.isMarked(uri), 'the closed file is forgotten');
    await vscode.window.showTextDocument(uri);
    assert.equal(await lenses(), 0);

    await vscode.commands.executeCommand('racoon.toggleMarks');
    assert.equal(settings().get('blocksInEditors'), 'always');
    assert.ok(await lenses() > 0);
    await vscode.commands.executeCommand('racoon.toggleMarks');
    assert.equal(settings().get('blocksInEditors'), 'fromRacoon');
    assert.equal(await lenses(), 0);
    await settings().update('blocksInEditors', undefined, vscode.ConfigurationTarget.Global);
  },

  'next and previous skip blocks that are Ok': async () => {
    const session = api.session()!;
    const [first, second, third] = session.snapshot.files.flatMap((file) => file.blocks);
    const before = statuses();
    const wasOk = [first!, second!, third!].filter((block) => session.status(block) === 'ok');
    session.approve(second!.id);
    session.withdrawApproval(first!.id);
    session.withdrawApproval(third!.id);
    const here = () => api.editors.target(undefined)?.id;
    await api.editors.open(first!);
    await vscode.commands.executeCommand('racoon.nextBlock');
    assert.equal(here(), third!.id);
    await vscode.commands.executeCommand('racoon.previousBlock');
    assert.equal(here(), first!.id);
    const settings = vscode.workspace.getConfiguration('racoon');
    await settings.update('navigateOkBlocks', true, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('racoon.nextBlock');
    assert.equal(here(), second!.id);
    await settings.update('navigateOkBlocks', undefined, vscode.ConfigurationTarget.Global);
    session.withdrawApproval(second!.id);
    for (const block of wasOk) session.approve(block.id);
    assert.deepEqual(statuses(), before);
  },

  'a file is ignored from the list, and the rules can be edited as text': async () => {
    const session = api.session()!;
    const before = statuses();
    const ignored = () => session.ignored.map((file) => file.path).join();
    const node = { kind: 'file', part: 'open', path: 'validate.ts' };
    // It ends only when the notification is closed.
    void vscode.commands.executeCommand('racoon.ignore', node);
    await until(() => ignored() === 'validate.ts', 'the file is ignored');
    await vscode.commands.executeCommand('racoon.openIgnored', { ...node, part: 'ignored' });
    await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'its changes are shown');
    await vscode.commands.executeCommand('racoon.stopIgnoring', { ...node, part: 'ignored' });
    await until(() => ignored() === '', 'the file is back');
    assert.deepEqual(statuses(), before);

    await vscode.commands.executeCommand('racoon.editIgnoreRules');
    const editor = vscode.window.activeTextEditor!;
    assert.equal(editor.document.languageId, 'ignore');
    const text = editor.document.getText();
    const replace = async (next: string) => {
      const { document } = editor;
      await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, document.lineCount, 0), next));
      await document.save();
    };
    await replace('valid*\n');
    await until(() => ignored() === 'validate.ts', 'saving the rules applies them');
    await replace(text);
    await until(() => ignored() === '', 'and changing them back too');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    assert.deepEqual(statuses(), before);
  },

  'the list can show only some categories, whose rules can be edited': async () => {
    const session = api.session()!;
    const before = statuses();
    const shown = () => session.snapshot.files.filter((file) => session.isShown(file.path)).map((file) => file.path).join();
    const all = shown();
    await vscode.commands.executeCommand('racoon.editCategories');
    await until(() => api.categories.ready, 'the page script has started');
    assert.deepEqual(session.categories.map(({ name }) => name), ['Code', 'Docs', 'Data & Config', 'Media', 'Other']);

    session.setFilter(['docs']);
    assert.equal(shown(), '');
    assert.equal(api.changesView.badge?.value, before.filter((status) => !status.endsWith(':ok')).length, 'the count stays the real one');
    const file = path.join(api.categories.folder, 'docs.racoon-category');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    assert.equal(document.languageId, 'ignore');
    const editor = await vscode.window.showTextDocument(document);
    const rules = document.getText();
    const replace = async (next: string) => {
      await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, document.lineCount, 0), next));
      await document.save();
    };
    await replace('valid*\n');
    await until(() => shown() === 'validate.ts', 'saving the rules applies them');
    await replace(rules);
    await until(() => shown() === '', 'and changing them back too');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.commands.executeCommand('racoon.clearFilter');
    assert.equal(shown(), all);
    assert.deepEqual(statuses(), before);
  },

  'the categories to show are ticked in a list': async () => {
    const session = api.session()!;
    await vscode.commands.executeCommand('racoon.filter');
    // The list takes a moment to open; ticking its first row before that does nothing.
    for (let tries = 0; tries < 10 && session.filter.size === 0; tries++) {
      await vscode.commands.executeCommand('quickInput.first');
      await vscode.commands.executeCommand('workbench.action.quickPickManyToggle');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.deepEqual([...session.filter], ['code']);
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await vscode.commands.executeCommand('racoon.clearFilter');
    assert.equal(session.filter.size, 0);
  },

  'a whole file is marked Ok from the list, and back': async () => {
    const session = api.session()!;
    const before = statuses();
    const row = { kind: 'file', part: 'open', path: 'order.ts' };
    await vscode.commands.executeCommand('racoon.list.ok', row);
    assert.deepEqual(statuses().slice(0, 2), ['calcTotal():ok', 'saveOrder():ok']);
    assert.equal(statuses()[2], before[2], 'other files are left alone');
    await vscode.commands.executeCommand('racoon.list.undo', { ...row, part: 'ok' });
    assert.deepEqual(statuses().slice(0, 2), ['calcTotal():needs_review', 'saveOrder():needs_review']);
    if (before[0]!.endsWith(':ok')) session.approve(blockId('calcTotal()'));
    assert.deepEqual(statuses(), before);
  },

  'a new file is one row with one Ok, whatever is in it': async () => {
    const session = api.session()!;
    const fresh = path.join(root, 'fresh.ts');
    const code = (name: string) => `export function ${name}() {\n  step();\n  step();\n}\n`;
    // Only a parser knows that `fake` is a text, so this also tells that the parsers are in the package.
    const content = `${code('first')}\n${code('second').replace('step()', 'step(`\nfunction fake() {\n}\n`)')}`;
    writeFileSync(fresh, content);
    try {
      await until(() => session.findFile('fresh.ts')?.blocks.length === 2, 'the file is noticed');
      const states = () => session.findFile('fresh.ts')!.blocks.map((block) => session.status(block)).join();
      const { document } = await api.editors.open(session.findBlock(blockId('second()'))!);
      const titles = async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri))
        .map((lens) => lens.command!.title);
      assert.deepEqual(await titles(), [
        '$(arrow-up)', '$(arrow-down)', 'New file · 2 blocks', 'Ok File', 'Delete File',
        'Comment on first()', 'Propose Code', 'Comment on second()', 'Propose Code',
      ]);
      await vscode.commands.executeCommand('racoon.block.ok', blockId('second()'));
      assert.equal(states(), 'ok,ok');
      await vscode.commands.executeCommand('racoon.block.undo', blockId('first()'));
      assert.equal(states(), 'needs_review,needs_review');
      await vscode.commands.executeCommand('racoon.block.revert', blockId('first()'));
      assert.equal(existsSync(fresh), false, 'the file goes away as a whole');
      await vscode.commands.executeCommand('racoon.undoRevert', session.reverted('fresh.ts')[0]!.id);
      assert.equal(readFileSync(fresh, 'utf8'), content);
    } finally {
      rmSync(fresh, { force: true });
    }
    await until(() => session.findFile('fresh.ts') === undefined, 'the file is gone');
  },

  'a rewritten file gets its old code back as a whole, and Undo brings the change back': async () => {
    const session = api.session()!;
    const before = readFileSync(order, 'utf8');
    const states = statuses();
    const wasOk = session.snapshot.files.flatMap((file) => file.blocks).filter((block) => session.status(block) === 'ok');
    const name = path.relative(root, order).replaceAll('\\', '/');
    const now = ['calcTotal', 'fresh'].map((fn) => `export function ${fn}() {\n  agent('${fn}');\n  return work();\n}\n`).join('\n');
    const file = () => session.findFile(name);
    writeFileSync(order, now);
    try {
      await until(() => file()?.rewritten === true, 'the file counts as rewritten');
      const { document } = await api.editors.open(file()!.blocks[0]!);
      await until(() => document.getText() === now, 'the editor shows the new code');
      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
      const titles = lenses.map((lens) => lens.command!.title);
      for (const title of [`Rewritten file · ${file()!.blocks.length} blocks`, 'Ok File', 'Revert File']) assert.ok(titles.includes(title), titles.join(' | '));
      await vscode.commands.executeCommand('racoon.block.revert', file()!.blocks[0]!.id);
      assert.equal(file(), undefined, 'nothing is left to review in it');
      assert.notEqual(readFileSync(order, 'utf8'), now);
      await vscode.commands.executeCommand('racoon.undoRevert', session.reverted(name)[0]!.id);
      assert.equal(readFileSync(order, 'utf8'), now);
    } finally {
      writeFileSync(order, before);
    }
    await until(() => file()?.rewritten === undefined && statuses().length === states.length, 'the file is as before');
    session.approveAll(wasOk);
    assert.deepEqual(statuses(), states);
  },

  'everything in the Ok section goes back to review at once': async () => {
    const session = api.session()!;
    const before = statuses();
    const blocks = session.snapshot.files.flatMap((file) => file.blocks);
    const wasOk = blocks.filter((block) => session.status(block) === 'ok');
    session.approveAll(blocks);
    const code = readFileSync(order, 'utf8');
    await vscode.commands.executeCommand('racoon.list.undoAll');
    assert.ok(blocks.every((block) => session.status(block) === 'needs_review'), statuses().join());
    assert.equal(readFileSync(order, 'utf8'), code);
    session.approveAll(wasOk);
    assert.deepEqual(statuses(), before);
  },

  'old code is put back from the editor, and Undo brings the change back': async () => {
    const session = api.session()!;
    const before = readFileSync(order, 'utf8');
    await vscode.commands.executeCommand('racoon.useEditor');
    await vscode.commands.executeCommand('racoon.block.revert', blockId('saveOrder()'));
    assert.equal(statuses().length, 2, 'the block left the list');
    assert.equal(readFileSync(order, 'utf8').split('  step();').length - 1, 19);
    const document = await vscode.workspace.openTextDocument(order);
    // The next block took the place of this file; go back to it, as from the list.
    const reopen = () => api.editors.show(document.uri, () => vscode.window.showTextDocument(document));
    const editor = await reopen();
    await until(() => document.getText() === readFileSync(order, 'utf8'), 'the editor shows the old code');
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
    const undo = lenses.find((lens) => lens.command!.title === 'Bring Change Back');
    assert.ok(undo, lenses.map((lens) => lens.command!.title).join(' | '));
    // With the cursor there, the same as Alt+U.
    editor.selection = new vscode.Selection(undo.range.start, undo.range.start);
    await vscode.commands.executeCommand('racoon.block.undo');
    assert.equal(readFileSync(order, 'utf8'), before);
    assert.equal(statuses()[1], 'saveOrder():needs_review');
    await until(() => document.getText() === before, 'the editor shows the change again');

    // After a decision the cursor is in the next block; Undo still finds the last one, then the one before it.
    await vscode.commands.executeCommand('racoon.block.revert', blockId('saveOrder()'));
    await until(() => document.getText() === readFileSync(order, 'utf8'), 'the editor shows the old code again');
    await vscode.commands.executeCommand('racoon.block.ok', blockId('validate()'));
    // The block at the cursor is Ok since long ago: that is not what was done last.
    const approved = session.status(session.findBlock(blockId('calcTotal()'))!) === 'ok';
    session.approve(blockId('calcTotal()'));
    const first = await reopen();
    const calc = api.editors.rangeOf(session.findBlock(blockId('calcTotal()'))!)!;
    first.selection = new vscode.Selection(calc.start, calc.start);
    await vscode.commands.executeCommand('racoon.block.undo');
    assert.equal(session.status(session.findBlock(blockId('validate()'))!), 'needs_review');
    assert.equal(session.reverted().length, 1);
    assert.equal(session.status(session.findBlock(blockId('calcTotal()'))!), 'ok');
    await vscode.commands.executeCommand('racoon.block.undo');
    assert.equal(session.reverted().length, 0);
    assert.equal(readFileSync(order, 'utf8'), before);
    await until(() => document.getText() === before, 'the change is back');
    if (!approved) session.withdrawApproval(blockId('calcTotal()'));

    // A new file with nothing else in it goes away as a whole.
    await vscode.commands.executeCommand('racoon.block.revert', blockId('validate()'));
    const gone = path.join(root, 'validate.ts');
    assert.equal(existsSync(gone), false);
    await vscode.commands.executeCommand('racoon.undoRevert', session.reverted('validate.ts')[0]!.id);
    assert.equal(existsSync(gone), true);
    assert.equal(statuses()[2], 'validate():needs_review');
  },

  'comments written in the editor become drafts': async () => {
    const session = api.session()!;
    let closed = 0;
    const write = (range: vscode.Range | undefined, text: string) =>
      vscode.commands.executeCommand('racoon.comment.create', {
        thread: { uri: vscode.Uri.file(order), range, dispose: () => closed++ }, text,
      });
    const { start } = api.editors.rangeOf(session.findBlock(blockId('saveOrder()'))!)!;
    // The + gives the line; a new line at the end of the file, for example, is in no block.
    await write(new vscode.Range(start.line, 0, start.line, 0), 'on a line');
    await write(undefined, 'on the file');
    assert.equal(closed, 2, 'the boxes were replaced by saved drafts');
    assert.deepEqual(session.drafts.map((draft) => [draft.track.kind, draft.lines?.start, draft.comment]), [
      ['code', start.line + 1, 'on a line'], ['file', undefined, 'on the file'],
    ]);
    for (const draft of session.drafts) session.discard(draft.id);
  },

  'the box tells apart a comment on the block and one on its lines': async () => {
    const session = api.session()!;
    const block = session.findBlock(blockId('saveOrder()'))!;
    await api.editors.open(block);
    const editor = vscode.window.activeTextEditor!;
    /** Writes in the box that has just been opened, the way a user does. */
    const say = async (text: string) => {
      const { length } = session.drafts;
      await until(() => vscode.window.activeTextEditor?.document.uri.scheme === 'comment', `there is a box for "${text}"`);
      await vscode.commands.executeCommand('type', { text });
      await vscode.commands.executeCommand('editor.action.submitComment');
      await until(() => session.drafts.length > length, `"${text}" is saved`);
      await until(() => vscode.window.activeTextEditor === editor, 'the editor has the focus again');
      // The cursor is put back right after that, and would take the place of the next selection.
      await new Promise((resolve) => setTimeout(resolve, 300));
    };
    const { start, end } = api.editors.rangeOf(block)!;
    await vscode.commands.executeCommand('racoon.block.comment', block.id);
    await say('all of it');
    // The same lines, chosen by hand.
    editor.selection = new vscode.Selection(start.line, 0, end.line, 1);
    await vscode.commands.executeCommand('racoon.block.comment');
    await say('these lines');
    assert.deepEqual(session.drafts.map((draft) => [draft.comment, draft.lines?.start]), [['all of it', undefined], ['these lines', start.line + 1]]);
    // With a comment there already, an unchanged line gets one too.
    editor.selection = new vscode.Selection(end.line + 3, 0, end.line + 5, 0);
    await vscode.commands.executeCommand('racoon.block.comment');
    await say('two more');
    assert.equal(session.drafts[2]!.lines?.code.length, 2);
    assert.equal(readFileSync(order, 'utf8'), editor.document.getText(), 'nothing was typed into the code');
    for (const draft of session.drafts) session.discard(draft.id);
  },

  'a version is written in the real file, with IntelliSense, and proposed': async () => {
    const session = api.session()!;
    const before = readFileSync(order, 'utf8');
    await vscode.commands.executeCommand('racoon.block.propose', blockId('saveOrder()'));
    const editor = vscode.window.activeTextEditor!;
    const { document } = editor;
    assert.equal(document.uri.fsPath.toLowerCase(), order.toLowerCase());
    const line = document.getText().split(/\r?\n/).findIndex((text) => text.includes('agent('));
    await editor.edit((edit) => edit.replace(document.lineAt(line).range, '  Math.'));
    // Asked through the same door as the suggestion list.
    let labels: string[] = [];
    const deadline = Date.now() + 15_000;
    while (!labels.includes('floor') && Date.now() < deadline) {
      const list = await vscode.commands.executeCommand<vscode.CompletionList>(
        'vscode.executeCompletionItemProvider', document.uri, document.lineAt(line).range.end,
      );
      labels = list.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
    }
    assert.ok(labels.includes('floor'), 'TypeScript completes the new code');

    await editor.edit((edit) => {
      edit.replace(document.lineAt(line).range, '  Math.floor(1);');
      edit.insert(new vscode.Position(0, 0), "import x from 'x';\n");
    });
    const elsewhere = async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri))
      .find((lens) => lens.command!.command === 'racoon.write.elsewhere')?.command!.title;
    const wait = Date.now() + 5000;
    while ((await elsewhere()) === undefined && Date.now() < wait) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await elsewhere(), '+1 change elsewhere', 'what is outside the block counts too');
    await vscode.commands.executeCommand('racoon.write.elsewhere');
    assert.equal(editor.selection.active.line, 0, 'and can be found');
    await vscode.commands.executeCommand('racoon.write.propose');
    assert.equal(readFileSync(order, 'utf8'), before, 'the file on disk was never touched');
    assert.equal(document.isDirty, false);
    assert.equal(document.getText().replaceAll('\r', ''), before.replaceAll('\r', ''), 'the editor is back too');
    const [draft] = session.drafts;
    assert.match(draft?.code ?? '', /Math\.floor\(1\);/);
    assert.doesNotMatch(draft?.code ?? '', /import/);
    assert.deepEqual(draft?.outside, [{ line: 1, removed: [], added: ["import x from 'x';"] }]);

    const shown = JSON.stringify(proposalLines(draft!, 1)!.map((line) => line.kind));
    assert.match(shown, /"removed","added"/, 'the proposal shows as a change');

    // Taking it up again brings everything back; cancelling an unchanged one is quiet.
    await vscode.commands.executeCommand('racoon.block.propose', blockId('saveOrder()'));
    assert.match(document.getText(), /^import x[\s\S]*Math\.floor/);
    await vscode.commands.executeCommand('racoon.write.propose');
    assert.equal(session.drafts[0]?.outside?.length, 1);
    await vscode.commands.executeCommand('racoon.block.deleteDraft', blockId('saveOrder()'));
    assert.equal(session.drafts.length, 0);
  },

  'with auto save on, proposing still puts the file back': async () => {
    const session = api.session()!;
    const before = readFileSync(order, 'utf8');
    const files = vscode.workspace.getConfiguration('files');
    await files.update('autoSave', 'afterDelay', vscode.ConfigurationTarget.Global);
    await files.update('autoSaveDelay', 200, vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('racoon.block.propose', blockId('saveOrder()'));
      const editor = vscode.window.activeTextEditor!;
      await editor.edit((edit) => edit.insert(editor.selection.active, '  autosaved();\n'));
      await until(() => readFileSync(order, 'utf8').includes('autosaved'), 'the file is saved by itself');
      assert.equal(api.edits.active, true, 'an automatic save decides nothing');
      // The unfinished version is now a block of its own in the list.
      await session.refresh();
      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', editor.document.uri);
      const own = lenses.filter((lens) => lens.command!.title !== '').map((lens) => lens.command!.title);
      assert.equal(own.filter((title) => title === 'Propose to Agent').length, 1);
      assert.equal(own.filter((title) => title === 'Propose Code').length, 0, own.join(' | '));
      const unread = statuses();
      await vscode.commands.executeCommand('racoon.block.ok');
      assert.deepEqual(statuses(), unread, 'an unfinished version cannot be approved');
      await vscode.commands.executeCommand('racoon.block.propose');
      assert.equal(api.edits.active, true);
      await vscode.commands.executeCommand('racoon.write.propose');
      assert.match(session.drafts[0]?.code ?? '', /autosaved/);
      assert.equal(readFileSync(order, 'utf8'), before);
      assert.equal(session.blockOf(session.drafts[0]!)?.label, 'saveOrder()');
      assert.equal(session.changedSince(session.drafts[0]!), false);

      // And once more, on top of the draft.
      await vscode.commands.executeCommand('racoon.block.propose', blockId('saveOrder()'));
      await until(() => readFileSync(order, 'utf8').includes('autosaved'), 'the draft is back in the file');
      await session.refresh();
      const again = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', editor.document.uri);
      assert.equal(again.filter((lens) => lens.command!.title === 'Edit Code' || lens.command!.title === 'Propose Code').length, 0);
      await vscode.commands.executeCommand('racoon.write.propose');
      assert.equal(session.drafts.length, 1);
      assert.match(session.drafts[0]?.code ?? '', /autosaved/);
      assert.equal(readFileSync(order, 'utf8'), before);
    } finally {
      await files.update('autoSave', undefined, vscode.ConfigurationTarget.Global);
      await files.update('autoSaveDelay', undefined, vscode.ConfigurationTarget.Global);
    }
    await session.refresh();
    for (const draft of session.drafts) session.discard(draft.id);
  },

  'what the agent writes meanwhile is neither lost nor proposed': async () => {
    const session = api.session()!;
    const before = readFileSync(order, 'utf8');
    await vscode.commands.executeCommand('racoon.block.propose', blockId('saveOrder()'));
    const editor = vscode.window.activeTextEditor!;
    const agent = `${before}// agent\n`;
    writeFileSync(order, agent);
    await until(() => editor.document.getText().includes('// agent'), 'the editor shows the new file');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const line = editor.document.getText().split(/\r?\n/).findIndex((text) => text.includes('agent('));
    await editor.edit((edit) => edit.insert(new vscode.Position(line, 0), '  mine();\n'));
    await session.refresh();
    await vscode.commands.executeCommand('racoon.write.propose');
    assert.equal(readFileSync(order, 'utf8'), agent);
    assert.match(session.drafts[0]?.code ?? '', /mine\(\);\n  agent\(/);
    assert.deepEqual(session.drafts[0]?.outside, []);
    session.discard(session.drafts[0]!.id);
    writeFileSync(order, before);
    await until(() => editor.document.getText().replaceAll('\r', '') === before.replaceAll('\r', ''), 'the file is back');
    await session.refresh();
  },

  'a version can be saved directly, and commented on': async () => {
    const session = api.session()!;
    const validate = path.join(root, 'validate.ts');
    session.saveComment(blockId('validate()'), 'use it everywhere');
    await vscode.commands.executeCommand('racoon.block.propose', blockId('validate()'));
    const { document } = vscode.window.activeTextEditor!;
    const start = document.positionAt(document.getText().indexOf('true'));
    await vscode.window.activeTextEditor!.edit((edit) => edit.replace(new vscode.Range(start, start.translate(0, 4)), 'false'));
    // The normal way to save, as with Ctrl+S.
    await vscode.commands.executeCommand('workbench.action.files.save');
    await until(() => !api.edits.active && session.drafts[0]?.own === true, 'the version is taken over');
    assert.match(readFileSync(validate, 'utf8'), /return false/);
    assert.match(session.preview(), /Comment:\*\* use it everywhere[\s\S]*I changed this code myself[\s\S]*return false/);
    session.discard(session.drafts[0]!.id);
    assert.equal(statuses()[2], 'validate():ok');
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', document.uri);
    assert.deepEqual(lenses.map((lens) => lens.command!.title), ['$(arrow-up)', '$(arrow-down)', 'New file · Edited by you · Ok', 'Undo']);
    assert.equal(await session.undoEdit(session.ownOf(session.findBlock(blockId('validate()'))!)!), 'restored');
    assert.match(readFileSync(validate, 'utf8'), /return true/);
    assert.equal(statuses()[2], 'validate():needs_review');
    await vscode.commands.executeCommand('racoon.usePanel');
  },

  'the message page loads and leaves out what is kept for later': async () => {
    const session = api.session()!;
    session.saveDraft(blockId('saveOrder()'), { comment: 'for later' });
    const draft = session.drafts.find((thread) => thread.comment === 'for later')!;
    await vscode.commands.executeCommand('racoon.recap');
    await until(() => api.recap.ready, 'the message page asks for its content');
    session.hold(draft.id, true);
    assert.doesNotMatch(session.preview(), /for later/);
    session.discard(draft.id);
  },

  'sending copies the drafts to the clipboard': async () => {
    const session = api.session()!;
    session.saveDraft(blockId('saveOrder()'), { comment: 'separă validarea' });
    const clipboard = await vscode.env.clipboard.readText();
    // Something other than text may be there; it could not be put back.
    if (clipboard === '') return 'the clipboard holds something other than text';
    try {
      await vscode.commands.executeCommand('racoon.send');
      const message = await vscode.env.clipboard.readText();
      assert.match(message, /\n\n## 1\. `order\.ts` · saveOrder\(\)/);
      assert.match(message, /Comment:\*\* separă validarea/);
    } finally {
      await vscode.env.clipboard.writeText(clipboard);
    }
    assert.equal(statuses()[1], 'saveOrder():sent');
  },

  'an image is a single row, with a single comment': async () => {
    const session = api.session()!;
    const logo = path.join(root, 'logo.png');
    const image = () => session.findFile('logo.png')?.blocks[0];
    writeFileSync(logo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    try {
      await until(() => image() !== undefined, 'the image is noticed');
      await vscode.commands.executeCommand('racoon.changes.focus');
      await api.panel.open('logo.png', image()!.id);
      const selected = () => api.changesView.selection[0];
      await until(() => selected()?.path === 'logo.png', 'the image is selected in the list');
      assert.equal(selected()!.kind, 'file');
      await vscode.commands.executeCommand('racoon.list.ok', selected());
      assert.equal(session.status(image()!), 'ok');
    } finally {
      rmSync(logo);
    }
    await until(() => image() === undefined, 'the image is gone');
  },

  'a commit empties the list and its blocks can still be reviewed': async () => {
    const session = api.session()!;
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.deepEqual(git('status', '--short').trim().split(/\s*\n\s*/), ['M order.ts', '?? validate.ts']);
    git('add', '-A');
    git('commit', '-qm', 'agent');
    await until(() => statuses().length === 0, 'the commit is noticed');
    assert.equal(api.raccoon.here, false, 'open comments are still in the list');
    for (const thread of [...session.looseThreads(), ...session.fileThreads()]) session.discard(thread.id);
    // With nothing in the list, the raccoon takes its place, and leaves it when there is something again.
    const raccoon = (on: boolean) => vscode.commands.executeCommand(on ? 'racoon.showRaccoon' : 'racoon.hideRaccoon');
    const away = () => !api.raccoon.here && api.changesView.visible;
    await vscode.commands.executeCommand('racoon.changes.focus');
    await until(away, 'without the raccoon, the empty list is shown');
    await raccoon(true);
    await until(() => api.raccoon.here && api.raccoon.ready, 'the raccoon is there and its page has started');
    await until(() => !api.changesView.visible, 'the list made room');
    await vscode.commands.executeCommand('racoon.refresh');
    assert.equal(api.raccoon.here, true, 'a refresh that finds nothing does not move it');
    const extra = path.join(root, 'extra.ts');
    writeFileSync(extra, 'export const extra = 1;\n');
    await until(() => statuses().length === 1, 'the new file is noticed');
    assert.equal(api.changesView.badge?.value, 1, 'the number does not wait for the raccoon');
    assert.equal(api.raccoon.here, true, 'it shows what it found first');
    await until(away, 'then the list is back');
    // What the user asks for is shown over a full list too.
    await vscode.commands.executeCommand('racoon.refresh');
    assert.equal(api.raccoon.here, true, 'the refresh is over, and the raccoon still shows it');
    await until(away, 'the list is back after the refresh');
    await raccoon(false);
    rmSync(extra);
    await until(() => statuses().length === 0, 'the file is gone');
    await session.setScope({ kind: 'since', base: git('rev-parse', 'HEAD~1').trim() });
    assert.equal(session.scopeLabel, 'Last commit');
    assert.equal(statuses()[0], 'calcTotal():ok');
    assert.equal(statuses()[2], 'validate():needs_review');
  },
};

/** Entry point called by VS Code through --extensionTestsPath. */
export async function run(): Promise<void> {
  const results: { name: string; error?: string; skipped?: string }[] = [];
  /** @param running the test that starts now, to know where it stopped if it never ends */
  const report = (running?: string) =>
    writeFileSync(process.env['RACOON_E2E_RESULT']!, JSON.stringify({ version: vscode.version, running, results }));
  for (const [name, body] of Object.entries(tests)) {
    report(name);
    try {
      const skipped = await body();
      results.push({ name, ...(skipped && { skipped }) });
    } catch (error) {
      results.push({ name, error: error instanceof Error ? String(error.stack) : String(error) });
      // What it left unsaved would make the next tests wait for an answer that nobody gives.
      for (const document of vscode.workspace.textDocuments.filter(({ isDirty, uri }) => isDirty && uri.scheme === 'file')) {
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand('workbench.action.files.revert');
      }
    }
  }
  report();
  if (results.some((result) => result.error)) throw new Error('e2e tests failed');
}
