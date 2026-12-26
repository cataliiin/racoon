import { createHash } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import { allBlocks } from '../core/types.ts';
import { findRepository, hasGitFolder, safeDirectoryCommand } from '../git/history.ts';
import { useParsers } from '../parsers/parsers.ts';
import { Categories } from '../session/rules/categories.ts';
import { IgnoreRules } from '../session/rules/ignoreRules.ts';
import { ReviewSession } from '../session/session.ts';
import { Store } from '../session/store.ts';
import { amountOf, finishedText, requestsText } from '../session/view/words.ts';
import { decideActions } from './actions/decide.ts';
import { goToActions } from './actions/goTo.ts';
import { messageActions } from './actions/message.ts';
import { rowActions } from './actions/rows.ts';
import type { App, Surface } from './app.ts';
import { registerCommands } from './commands.ts';
import { CodeEdits } from './editor/codeEdits.ts';
import { EditorComments } from './editor/editorComments.ts';
import { EditorReview } from './editor/editorReview.ts';
import { CHANGES_VIEW_ID, ChangesProvider, IGNORED_VIEW_ID, type Layout, type Node, OK_VIEW_ID, rowColors } from './list/changesView.ts';
import { ListFollower } from './list/follower.ts';
import { pickScope } from './list/scopePicker.ts';
import { CategoriesPage } from './pages/categoriesPage.ts';
import { ReviewPanel } from './pages/panel.ts';
import { RACCOON_VIEW_ID, RaccoonView } from './pages/raccoonView.ts';
import { RecapPage } from './pages/recapPage.ts';
import { Shortcuts } from './shortcuts.ts';
import { keyOf, watch } from './watch.ts';

export interface RacoonApi {
  readonly provider: ChangesProvider;
  readonly changesView: vscode.TreeView<Node>;
  readonly okView: vscode.TreeView<Node>;
  readonly ignoredView: vscode.TreeView<Node>;
  readonly panel: ReviewPanel;
  readonly recap: RecapPage;
  readonly raccoon: RaccoonView;
  readonly categories: CategoriesPage;
  readonly editors: EditorReview;
  readonly edits: CodeEdits;
  /** Resolves when the project has been read for the first time. */
  readonly started: Promise<void>;
  session(): ReviewSession | null;
}

let current: ReviewSession | null = null;

export function activate(context: vscode.ExtensionContext): RacoonApi {
  useParsers(context.asAbsolutePath('dist/parsers'));
  const layout = context.workspaceState.get<Layout>('layout', 'tree');
  const provider = new ChangesProvider(layout);
  const view = vscode.window.createTreeView(CHANGES_VIEW_ID, { treeDataProvider: provider.list('open'), canSelectMany: true });
  const okView = vscode.window.createTreeView(OK_VIEW_ID, { treeDataProvider: provider.list('ok'), canSelectMany: true });
  const ignoredView = vscode.window.createTreeView(IGNORED_VIEW_ID, { treeDataProvider: provider.list('ignored'), canSelectMany: true });

  const lists = { open: view, ok: okView, ignored: ignoredView };
  const follower = new ListFollower(provider, lists);
  const shortcuts = new Shortcuts(context);
  // The same in all projects, so not in the storage of this one.
  const categories = new Categories(path.join(context.globalStorageUri.fsPath, 'categories'));

  const app: App = {
    context, provider, lists, shortcuts, categories,
    decisions: [],
    surface: context.workspaceState.get<Surface>('surface', 'panel'),
    follow: (place) => follower.follow(place),
    get current() { return current; },
    get editors() { return editors; },
    get comments() { return comments; },
    get edits() { return edits; },
    get panel() { return panel; },
    get recap() { return recap; },
    get categoriesPage() { return categoriesPage; },
  };
  const goTo = goToActions(app);
  const decide = decideActions(app, goTo);
  const message = messageActions(app);
  const rows = rowActions(app);

  const editors = new EditorReview(
    () => current,
    (block, file) => follower.follow({ path: file.path, ...(block && { blockId: block.id }) }),
    shortcuts,
  );
  const comments = new EditorComments(() => current, editors);
  const edits = new CodeEdits(() => current, editors, (result) => void decide.afterWriting(result), (uri) => comments.redraw(uri), shortcuts);
  const panel = new ReviewPanel(context.extensionUri, () => current, { ...goTo, ...decide, recap: message.recap, pickScope: chooseScope }, shortcuts);
  const recap = new RecapPage(context.extensionUri, () => current, { ...goTo, ...decide, ...message }, shortcuts);
  const categoriesPage = new CategoriesPage(context.extensionUri, categories, () => current, (file) => panel.open(file));
  const raccoon = new RaccoonView(context.extensionUri, {
    session: () => current,
    seesList: () => view.visible,
    emptyList: (on) => provider.hold(on),
    refresh: () => search(async () => current?.refresh()),
    pickScope: chooseScope,
  });

  async function chooseScope(): Promise<void> {
    const session = current;
    if (session) await pickScope(session, (scope) => search(() => session.setScope(scope), true));
  }

  async function setLayout(next: Layout): Promise<void> {
    void vscode.commands.executeCommand('setContext', 'racoon.layout', next);
    provider.setLayout(next);
    follower.forget();
    follower.follow();
    await context.workspaceState.update('layout', next);
  }

  /** For what the user asked for: the raccoon shows the work in the place of the list, or the list has its bar. */
  function search(work: () => Promise<void>, other = false): Promise<void> {
    return raccoon.search(async () => {
      await vscode.window.withProgress({ location: { viewId: raccoon.here ? RACCOON_VIEW_ID : CHANGES_VIEW_ID } }, work);
    }, other);
  }

  function render(): void {
    provider.show(current);
    const { done, total } = current?.progress() ?? { done: 0, total: 0 };
    const drafts = current?.drafts.length ?? 0;
    view.description = current ? `${current.scopeLabel}${total > 0 ? ` · ${done} of ${total} Ok` : ''}` : '';
    const session = current;
    const filtered = (session?.filter.size ?? 0) > 0;
    const okShown = !session || !filtered ? done
      : session.progress(allBlocks(session.snapshot).filter((block) => session.isShown(block.path))).done +
        session.reverted().filter(({ block }) => session.isShown(block.path)).length;
    okView.description = done === 0 ? '' : filtered ? `${okShown} of ${done} shown` : String(done);
    const ignored = current?.ignored.length ?? 0;
    ignoredView.description = ignored === 1 ? '1 file' : `${ignored} files`;
    view.badge =
      total > done ? { value: total - done, tooltip: `Not Ok yet: ${amountOf(current!, current!.filterOk(allBlocks(current!.snapshot), false))}` } : undefined;
    const lines = [
      current?.error,
      current && finishedText(current),
      current && requestsText(current),
    ].filter(Boolean);
    view.message = lines.join('\n');
    for (const [key, value] of Object.entries({
      state: current ? 'ready' : !vscode.workspace.isTrusted ? 'untrusted' : allowCommand ? 'unsafe' : 'none',
      hasDrafts: drafts > 0,
      hasOk: okShown > 0,
      filtered,
      empty: current !== null && current.loaded && total === 0,
      since: current?.scope.kind === 'since',
      hasIgnored: ignored > 0,
    })) {
      void vscode.commands.executeCommand('setContext', `racoon.${key}`, value);
    }
    editors.update();
    comments.update();
    void panel.update();
    recap.update();
    raccoon.update(provider.isEmpty && !current?.error && !(current && requestsText(current)), view.description);
    void categoriesPage.update();
    // A block that has just become OK is now in the other list.
    follower.follow();
    void greet(total - done, done > 0 || drafts > 0 || (session?.requests.total ?? 0) > 0);
  }

  /** Once, on the first changes after installing: until then nothing tells the user where to start. */
  async function greet(left: number, used: boolean): Promise<void> {
    if ((left === 0 && !used) || context.globalState.get('greeted')) return;
    await context.globalState.update('greeted', true);
    if (used) return;
    const answer = await vscode.window.showInformationMessage(
      left === 1 ? 'Racoon found 1 change to review.' : `Racoon found ${left} changes to review.`, 'Start',
    );
    if (!answer) return;
    await vscode.commands.executeCommand(`${CHANGES_VIEW_ID}.focus`);
    await goTo.review();
  }

  let starting: Promise<void> | null = null;

  /** Two at once would leave two reviews writing the same file. */
  function start(): Promise<void> {
    starting ??= search(openReview).finally(() => (starting = null));
    return starting;
  }

  async function copyAllowCommand(): Promise<void> {
    if (!allowCommand) return;
    await vscode.env.clipboard.writeText(allowCommand);
    void vscode.window.setStatusBarMessage('$(check) Copied. Run it in a terminal, then choose Look Again.', 6000);
  }

  let failure: string | null = null;
  /** What the user can run when Git refuses the folder. Racoon leaves the settings of Git alone. */
  let allowCommand: string | null = null;

  /** Racoon starts with every window, so a failure waits until the user looks at the list. */
  function tellFailure(): void {
    if (failure === null || !view.visible) return;
    void vscode.window.showErrorMessage(`Racoon could not start: ${failure}`);
    failure = null;
  }

  async function openReview(): Promise<void> {
    // Git runs what the settings of a repository say, so not before the user trusts it.
    if (!vscode.workspace.isTrusted) return render();
    failure = null;
    allowCommand = null;
    void vscode.commands.executeCommand('setContext', 'racoon.state', 'loading');
    try {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        if (folder.uri.scheme !== 'file' || !context.storageUri) continue;
        if (!await hasGitFolder(folder.uri.fsPath)) continue;
        const repository = await findRepository(folder.uri.fsPath);
        if (!repository) continue;
        const name = createHash('sha256').update(repository.realRoot).digest('hex').slice(0, 16);
        const store = new Store(path.join(context.storageUri.fsPath, `review-${name}.json`));
        const { state, damagedCopy } = await store.load();
        if (damagedCopy) {
          void vscode.window.showWarningMessage(
            `The review data was damaged and starts from scratch. The old copy is at ${damagedCopy}`,
          );
        }
        // Named for the tab it is edited in.
        const rules = new IgnoreRules(path.join(context.storageUri.fsPath, name, 'racoon-ignore'));
        const session = new ReviewSession(repository, state, store, rules, categories);
        current = session;
        session.onStep = (step) => raccoon.step(step);
        context.subscriptions.push(
          { dispose: session.onChange(render) },
          vscode.workspace.onDidSaveTextDocument(({ uri }) => {
            if (keyOf(uri) === keyOf(vscode.Uri.file(rules.file))) void session.refresh();
            else if (rows.isCategoryFile(uri)) void session.sortAgain();
          }),
          ...watch(session),
        );
        await session.refresh();
        return;
      }
      render();
    } catch (error) {
      allowCommand = safeDirectoryCommand(error);
      render();
      // The list explains this one.
      if (allowCommand) return;
      failure = error instanceof Error ? error.message : String(error);
      tellFailure();
    }
  }

  let moving: NodeJS.Timeout | undefined;
  context.subscriptions.push(
    shortcuts,
    vscode.window.registerWebviewViewProvider(RACCOON_VIEW_ID, raccoon),
    shortcuts.onChange(() => {
      panel.showHints();
      recap.showHints();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (['racoon.contextLines', 'racoon.navigateOkBlocks'].some((name) => event.affectsConfiguration(name))) void panel.update();
      if (event.affectsConfiguration('racoon.showRaccoon')) render();
      if (event.affectsConfiguration('racoon.blocksInList')) {
        provider.show(current);
        follower.forget();
        follower.follow();
      }
      if (['racoon.codeView', 'racoon.previewMarkdown'].some((name) => event.affectsConfiguration(name))) void panel.followView();
    }),
    view,
    ignoredView,
    okView,
    okView.onDidChangeVisibility(({ visible }) => {
      follower.forget();
      if (visible) follower.follow();
    }),
    vscode.window.registerFileDecorationProvider(rowColors),
    view.onDidChangeVisibility(({ visible }) => {
      follower.forget();
      if (visible) {
        follower.follow();
        raccoon.look();
      }
      tellFailure();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => void start()),
    panel,
    recap,
    categoriesPage,
    editors,
    comments,
    edits,
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (!editors.fileOf(document.uri)) return;
      // Comments follow their blocks, once the typing pauses.
      clearTimeout(moving);
      moving = setTimeout(() => comments.update(), 150);
    }),
    { dispose: () => clearTimeout(moving) },
    // The code in comments is colored for the theme.
    vscode.window.onDidChangeActiveColorTheme(() => comments.update()),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (editors.fileOf(document.uri)) comments.update();
    }),
    ...registerCommands(app, goTo, decide, message, rows, {
      setLayout, copyAllowCommand, pickScope: chooseScope,
      refresh: () => (current ? search(() => current!.refresh()) : start()),
    }),
  );

  void vscode.commands.executeCommand('setContext', 'racoon.surface', app.surface);
  void vscode.commands.executeCommand('setContext', 'racoon.layout', layout);
  return { provider, changesView: view, okView, ignoredView, panel, recap, raccoon, categories: categoriesPage, editors, edits, started: start(), session: () => current };
}

export async function deactivate(): Promise<void> {
  await current?.flush();
  current = null;
}
