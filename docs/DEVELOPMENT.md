# Developing Racoon

How to build and test Racoon, how the code is organized, and why it works the way it does. For using it, see [Getting started](GETTING_STARTED.md) and the [user guide](GUIDE.md).

- [Getting started](#getting-started)
- [Architecture](#architecture)
- [How it works](#how-it-works)
- [Design rules](#design-rules)
- [Documentation](#documentation)
- [VS Code limits](#vs-code-limits)
- [Differences between systems](#differences-between-systems)
- [Risks](#risks)
- [Scope](#scope)

## Getting started

You need Git, VS Code 1.100 or newer, and a Node.js version that runs TypeScript files directly. Node.js 24 is what the project is developed with.

```powershell
npm install
```

To try your changes, open the folder in VS Code and press `F5` (**Run Racoon**). It builds the extension and opens it in a second window.

| Command | What it does |
| --- | --- |
| `npm run build` | Bundles the extension and its pages into `dist/` |
| `npm run typecheck` | Checks the types of the extension, the tests and the pages |
| `npm test` | Runs the unit tests, and the integration tests on temporary Git repositories |
| `npm run test:e2e` | Runs the packaged files in a real VS Code, with a separate profile |
| `npm run ui` | Opens the panel in a browser, on a sample project |
| `npm run package` | Creates the `.vsix` file |

The end-to-end tests find VS Code on their own on Windows and macOS. Elsewhere, set `VSCODE_PATH` to its executable. `node scripts/e2e.mjs --link` runs them on a project opened through a symbolic link, after `npm run test:e2e` has built the files. You can work in another window meanwhile: VS Code behaves as if it had the focus. If a run never ends, it is stopped after three minutes and says at which test. The clipboard test is skipped when your clipboard holds something other than text, so that it is not lost.

In the package, the links and images of the README point to the `main` branch on GitHub. Push before publishing, or the page of the extension shows the old ones.

### Publishing

1. Raise `version` in `package.json` and describe the changes in `CHANGELOG.md`. A version number cannot be used twice.
2. Run the checks below, then `npm run package`.
3. Upload the `.vsix` file on the [publisher page](https://marketplace.visualstudio.com/manage/publishers/cataliiin).

The name of the publisher is part of where VS Code keeps the saved reviews, so changing it would leave them behind. The build puts the licenses of the bundled libraries in `dist/licenses.txt` and stops if one is missing. Those of the parsers are in `src/parsers/licenses.txt`, because their packages do not list them.

Before committing, run `npm run typecheck`, `npm test` and `npm run test:e2e`.

## Architecture

```
src/
  core/         no vscode, no disk access
    diff/       from Git's text to lines, and lines compared with lines
    code/       which functions and classes a file has, and what they are called
    blocks/     changed lines made into blocks; uses the two above, never the other way around
    review/     Ok, following comments, what is new, the message
    edits/      proposed code, writing it, putting old code back
    formats/    Markdown, CSV, notebooks, images, fonts, archives, syntax colors
    util/       small helpers without a subject of their own
  git/          runs Git and reads files; no vscode
  session/      joins core, Git and the saved data; no vscode
    rules/      categories and ignore rules
    view/       what the lists and pages show, made from a session
  parsers/      loads the parsers that recognize functions
  extension/    startup and the list of commands; the only layer that imports vscode
    actions/    what the commands and buttons do
    list/       the sidebar and its pickers
    editor/     blocks, comments and proposed code in editors
    pages/      hosts for the pages
  webview/      the pages: Review and Send, categories, and the raccoon
    panel/      the review panel
    common/     what the pages share
  shared/       messages between the extension and its pages
test/
  unit/         core, and rules about the code itself
  integration/  sessions on temporary Git repositories
  e2e/          the extension in a real VS Code
  ui/           the panel in a browser
```

`test/unit/layers.test.ts` fails when `core`, `git` or `session` imports something it must not. This keeps the review logic testable without VS Code. A new file goes in the folder of its subject, and its unit test has the same name.

### Where to start reading

| To change | Start with |
| --- | --- |
| How changes become blocks | `src/core/blocks/buildFile.ts`, `src/core/code/splitFile.ts` |
| How changes are grouped | `src/core/blocks/functionBlocks.ts` |
| When a block is a whole function | `src/core/blocks/wholeFunctions.ts` |
| Which function a change belongs to | `src/core/blocks/pairFunctions.ts` |
| How functions are recognized | `src/core/code/syntax.ts`, and `src/core/code/symbols.ts` where there is no parser |
| When Ok still holds | `src/core/review/approvals.ts` |
| How a comment finds its block again | `src/core/review/tracking.ts` |
| How a comment follows its lines | `src/core/review/lines.ts` |
| What became of code that left the review | `src/core/review/whereabouts.ts` |
| The text the agent gets | `src/core/review/message.ts` |
| What a decision or a comment changes | `src/session/session.ts` |
| Putting old code back | `src/session/reverts.ts`, `src/core/edits/revert.ts` |
| What the lists and pages show | `src/session/view/panelState.ts`, `src/session/view/words.ts` |
| Which commands there are | `src/extension/commands.ts` |
| What a command does, and what it tells the user | `src/extension/actions/` |
| Startup, and what is refreshed after a change | `src/extension/extension.ts` |
| When the project is read again | `src/extension/watch.ts` |
| Highlights and actions in editors | `src/extension/editor/editorReview.ts`, `src/extension/editor/codeEdits.ts` |
| The panel: what it shows | `src/webview/panel/frame.ts`, `src/webview/panel/blockCard.ts`, `src/webview/panel/pieceCard.ts` |
| The panel: comments and code being written | `src/webview/panel/writing.ts`, `src/webview/panel/comments.ts`, `src/webview/panel/codeEditor.ts` |
| The panel: shortcuts and moving between blocks | `src/webview/panel/press.ts`, `src/webview/panel/reading.ts` |
| Review and Send | `src/webview/recap.ts`, `src/session/view/recapState.ts` |
| Categories and their default rules | `src/session/rules/categories.ts`, `src/session/rules/defaultCategories.ts` |
| The raccoon: when it moves and what it says | `src/session/view/raccoonState.ts`, `src/extension/pages/raccoonView.ts` |
| How the raccoon looks | `src/webview/raccoon.ts`, `src/webview/raccoonDrawing.ts` |
| The page where categories are edited | `src/webview/categories.ts`, `src/extension/pages/categoriesPage.ts` |

The actions get what they work with from `App` (`src/extension/app.ts`), which `extension.ts` fills in at startup. The panel keeps its state in `page` (`src/webview/panel/page.ts`), and `main.ts` puts its parts together. What a part needs from one that comes after it goes through `App` or `whole`, so no file imports another in a circle.

## How it works

### Reading changes

Racoon compares a starting commit with the files on disk. Untracked files are registered in a temporary copy of the Git index, so the user's own index is never modified. Diff options are set explicitly, so personal Git settings cannot change the result. One file must never stop the others: those that vanish or cannot be read meanwhile are left out of the comparison, and the second kind is still listed.

The starting point is saved as a commit hash. It does not move when the agent commits.

### Blocks

A block is a whole short function, or a few changed lines with up to three context lines on each side. Outside short functions, changes with up to four unchanged lines between them are together (`TOGETHER` in `src/core/diff/hunks.ts`), unless they are in different functions; from five on, they are separate. Git joins them up to six, so `splitHunk` takes its hunks apart. With five lines between two blocks, the one below has three and the one above two, so an Ok on the one above falls when the other comes or goes. The `racoon.contextLines` setting affects only what is displayed, never how blocks are built or recognized.

Changes without lines, such as renames, get a block too, and so do files that cannot be read or are too large to compare. Notebooks have a block for each cell.

A file with an old version and a parser goes through these steps in `functionPieces` (`src/core/blocks/functionBlocks.ts`):

1. `readFileDiff` lays the changes over the whole file, and `pairFunctions` gives each line to its own function.
2. `wholeFunctions` finds the short functions with a change in them.
3. `giveFillerAway` adds the blank lines and braces next to them.
4. `joinNear` groups the changes that are left.
5. `withLinesAround` adds context lines to those groups, and `partOf` counts the changes of each long function.

**Whole functions** (`src/core/blocks/wholeFunctions.ts`) need a parser and the old version of the file, which `readSnapshot` reads for all files at once. The changes are laid over the whole file, and each function of 3 to 64 lines (`LONGEST_FUNCTION`) with a change in it becomes a piece; what is left is grouped by the rule above. Pieces never overlap, and together they have every changed line once. Each must also make sense when it is put back alone, so a run of changed lines is cut only if:

- no piece holds only a part of an old function;
- each part closes the brackets it opens;
- functions that cannot be told apart fit in 64 lines together.

If not, it stays the hunk it was. A file without a parser has only hunks, taken apart by the same rule.

**One block is about one function** (`src/core/blocks/pairFunctions.ts`). Git compares lines, so it shows the changes of several functions as one, or keeps a brace that ended one function as the end of another. Before the changes are cut, the functions of both versions are paired:

- by class and name, and the code between functions by the lines that stayed; where old and new ones are left between two pairs, nobody knows which became which, so they stay together;
- each line goes to its own function, which puts a changed first line next to its old version;
- functions tied by a line that Git kept in the wrong one are compared again, each with its old version. If more than `FEW_MOVED` lines, and more than those that stay, only moved from one to the other, they are left as Git shows them: code that moved is not a change to read again. Nor are blank lines around a function that came or went: they stay where Git keeps them.

The blocks may then differ from what `git diff` prints, but put back or in, they still turn one version into the other. A test checks this on random changes.

**Context lines stop where the title does.** `frameOf` in `src/core/code/names.ts` finds the rows of the declarations that give a hunk its name, and `withLinesAround` cuts its context there, or adds the rest of the comment above the declaration. This is a part of the block itself, so the panel, the editor, the message and proposed code all agree. `Block.part` tells which change of the declaration it is, and `Block.frame` keeps how much of the declaration is left on each side, which is as far as `racoon.contextLines` can go. A side without a name is not cut, and neither is a deletion that is not made of whole declarations. A whole one has no current lines, so its place is the line that follows it.

**The place of a block is that of its changes.** `newStart` and `newCount` cover the whole block, context included, because that is how it is found and put back. What the user and the agent read goes through `changedLines` in `src/core/review/message.ts`, and what the editor draws goes through `changedPart` in `src/core/edits/placeBlocks.ts`. Both leave out the lines around.

**New files** are split at function level (`src/core/code/splitFile.ts`), Markdown at its headings, and every line belongs to exactly one block.

To the user such a file is one piece (`src/core/blocks/onePiece.ts`): one row, one card, one Ok. The blocks inside carry their own comments and come back one by one when they change.

**Functions** are recognized in two ways. For JavaScript, TypeScript, Python, Go, Java, C, C++, C#, Rust, PHP and Ruby, [tree-sitter](https://tree-sitter.github.io) reads the whole file and `src/core/code/syntax.ts` finds the declarations in its tree. The parsers are `.wasm` files in `dist/parsers`, and `src/parsers/parsers.ts` loads each one when the first file of its language changes. Everything else is read as text (`src/core/code/symbols.ts`): a declaration is a line at the base indentation that looks like one, and it lasts until the next. The same goes for minified files, for those over a million characters and for a parser that does not load. After a syntax error the rest of the tree is still used, except in Python and Ruby, where the indentation tells more. When the parser cannot make sense of the file at all, as in some C++ headers full of macros, the text is read instead. What was deleted is named from the old version of the file, read in the same way. Names are only a display aid: a wrong one never affects what counts as reviewed.

To add a language, add its parser and query to `LANGUAGES` in `src/core/code/syntax.ts`, its license to `src/parsers/licenses.txt` and an example to `test/unit/splitFile.test.ts`. The build copies the parser from `@vscode/tree-sitter-wasm`, or from `tree-sitter-wasms` where the first does not have it (`scripts/parsers.ts`).

In C and C++ a macro can stand where the parser expects something else, so `clean` blanks those in `class SHOP_API Cart {` and `void save() SHOP_NOEXCEPT {` before the file is read, with everything else left in its place. Functions defined by a macro, such as `TEST(Cart, Adds) {`, are named by the whole call, and in `int SHOP_NOINLINE(save)(int a) {` the name is the one inside. A `.h` file is read as C++.

**Rewritten files** are treated the same (`isRewritten` in `src/core/blocks/rewrittenBlocks.ts`): over 75% of the lines changed, counted in both versions, so that a file that only grew stays a list of hunks. Each function is paired with its old version, by name and then by content, and the two are compared again. Together the blocks still cover every change.

### Ok

An approval holds only when both of these match:

- **The text:** a fingerprint of the exact bytes in the block, context included.
- **The place:** the same position in the same old version or in the same new version. The second is what carries an Ok over a commit.

New files have no old version, so the order of their blocks is used instead. If a duplicate block was added or removed, its copies go back to review.

### Comments

A comment remembers its block as it was, and is matched again after every change:

1. An identical block in the same place, or the only identical block in the file.
2. The same place, with changed text.
3. A nearly identical block elsewhere, only when there is one clear match.
4. Otherwise, the comment stays with the file.

A comment on lines also has `Thread.lines`: their numbers and their code in the version of the block that `origin` holds. Where they are now is never saved, but found by comparing `origin` with the block (`followLines`). So the lines survive any number of changes, and they are only written anew together with `origin`: when the comment is sent, sent again or kept. `ReviewSession.isTouched` tells whether the lines changed, or something right next to them; `changedSince` is about the whole block, whose status depends on it.

Lines that did not change have no block. Their `origin` is of the kind `lines`, and holds only them. While the file is compared with the same old version, the changes above them give their exact place (`lineInOther`). After a commit they are looked for by their text and by the lines next to them (`whereabouts`). When a block covers them, the comment moves to it (`blockOverLines`).

### What is new since a decision

`src/core/review/since.ts` compares a block with how it was when the user last decided about it: `Thread.origin` for a comment, `ReviewState.seen` for an Ok. `ReviewSession.newsOf` picks the one that counts. The code is saved with the decision, so it does not depend on the messages.

The two versions must cover the same lines. In an existing file, the old line range of both blocks is compared, against the same old version. Where one is longer, the old lines fill the gap in the other, but only if no other block had changed them (`Anchor.untouched`). Blocks of a new file have no old lines, so their name has to match. In any doubt `linesSince` returns null and the whole change is shown: a wrong difference would hide code from the user.

`limitSeen` keeps the saved data small: for the oldest Oks and for very long blocks only the place is kept, which is enough for the label.

### The message

The message is built from parts (`MessagePart`). Both the copied Markdown and the preview come from the same parts, so the screen always shows what is sent. Code the agent can read in the file may be cut short; deleted lines, and code that is no longer in the review, never are. Code fences are longer than any run of backticks inside the code.

If writing to the clipboard fails, nothing is marked as sent.

### Saved data

Each project has one JSON file in the workspace storage that VS Code gives the extension. The file is replaced as a whole, and only when something changed. A damaged file is set aside rather than overwritten.

### Categories

Categories are the same in all projects, so they are in the global storage of the extension: `categories.json` holds their names and order, and each one has a text file with its rules. Git matches the rules, as for ignored files. The hash of the default rules written last tells whether the user edited them; if not, a new version replaces them.

The filter belongs to `ReviewSession` and is never saved. It only limits what is listed and where navigation goes; progress, approvals and the message do not know about it.

## Design rules

Please keep these when you change something.

**Trust**

- Every change shows up in the list. Ignored files stay visible in their own section.
- When in doubt, a block goes back to `needs_review`.
- Text written by the user is never lost, and code that changed in the meantime is never overwritten.
- Nothing is approved without the user asking. Marking many blocks Ok is always explicit, skips drafts and can be undone.

**Privacy and safety**

- Racoon starts with every window, so starting is quiet and cheap: no Git in a folder without a `.git`, none before the folder is trusted, and errors wait until the list is opened.
- No server, no API key, and no project code sent anywhere.
- Data stays local, is written only by the extension, and does not show in `git status`.
- Project code is rendered as text, never as HTML, under a strict Content Security Policy. Invisible characters are marked.

**Interface**

- The interface and the agent's message are in English.
- Wording does not assume who wrote the code: it may be the user's own.
- Everything works from the keyboard, and status never depends on color alone.
- Drafts save themselves. Empty and error states say what to do next.

## Documentation

Each fact has one home, so that it changes in one place:

- **`README.md`:** the page of the extension in the Marketplace. It shows what Racoon does and why to install it, and stays short: details go in the pages below, with a link.
- **`docs/GETTING_STARTED.md`:** installing, and a first review from start to end.
- **`docs/SHORTCUTS.md`, `docs/SETTINGS.md`, `docs/TROUBLESHOOTING.md`:** all shortcuts, all settings and where data is kept, and what to do when something does not work.
- **`docs/GUIDE.md`:** how each feature behaves in detail.
- **This file:** how and why it is built so.

A new shortcut goes in the tables of `docs/SHORTCUTS.md`, and a new setting in `docs/SETTINGS.md`. When the interface changes, take the images in `docs/images/` again.

## VS Code limits

These shaped the interface, and are worth knowing before you try to change it:

- **No VS Code editor inside a page.** The panel uses CodeMirror, which has no IntelliSense. **Continue in VS Code editor** covers the rest.
- **No floating toolbar over code.** That menu (`editor/content`) is a proposed API, so block actions are CodeLens items, whose color cannot be set.
- **No buttons on the title of a sidebar with several lists.** `viewContainer/title` is also a proposed API, so the buttons are on the **Changes** row.
- **No way to read the user's shortcuts.** Racoon reads `keybindings.json` just to display them. On remote machines and in separate profiles, buttons show the defaults.
- **No events while typing in a native comment box.** That is why comments in the editor need **Save Draft**.
- **No way to say what a new comment box is about.** Racoon opens it with a range that ends at a column no line has, and recognizes the box by it. On a line where a comment ends already, VS Code folds that one instead, so the box opens on the next free line.

## Differences between systems

Racoon is developed on Windows. These are the places where other systems behave differently:

- **Paths:** compare them with `pathKey` (`src/core/util/pathKey.ts`), never as plain text. macOS does not tell capitals apart and may keep accents as separate characters.
- **Symbolic links:** Git answers with the real path. `Repository.root` stays the way the folder was opened, and `realRoot` names the saved data.
- **Keys:** each shortcut has a `mac` key in `package.json`. `keyLabel` writes it with the symbols macOS uses.

## Risks

| Risk | How it is kept in check |
| --- | --- |
| A block nobody read shows as Ok | Strict matching, and tests with identical blocks, moved code and a changed starting point |
| A change is missing from the list | Tests on real repositories: no commits, renames, conflicts, unusual file names, CRLF |
| A comment lands on the wrong block | It moves only to a clear match, and otherwise stays with the file |
| Too much to read | Visible progress, keyboard navigation, generated files last, ignore rules |
| Slow updates in a large repository | One refresh at a time; files and blocks are looked up by name; measure before optimizing |
| One odd file stops the whole list | Unreadable and huge files get a block that says so, and `test/integration/sturdy.test.ts` covers them |

## Scope

Left out on purpose: AI review, agent replies inside the extension, sending to a chat automatically, teamwork, and blocking commits.

All planned features are built. What comes next depends on using Racoon on real projects:

- When do you go back to Source Control, and for what?
- How many blocks does a round have, and when do you start approving without reading?
- How often do you write code instead of a comment?
- Did a comment ever get lost, or show up on the wrong block?
