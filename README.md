# Racoon

**Review what your AI agent changed, block by block, and send it one precise message.**

![Reviewing two blocks: one is Ok, one gets a comment, and only the new code comes back](docs/images/demo.gif)

Coding agents change a lot at once, and every fix means reading the diff again. Racoon remembers what you have read and brings back only what is new.

- **Never read the same thing twice.** Ok holds for as long as the block stays exactly the same.
- **Say exactly what you mean.** Each comment reaches the agent with its file, function, lines and code.
- **Miss nothing.** Every change is in the list, including new files, renames, binaries and permissions.
- **Keep your code private.** No server, no API key, no telemetry.

It works with Claude Code, Codex, Copilot or any other agent you can paste a message to, and just as well for changes you made yourself. Racoon has no AI of its own: you do the reviewing.

**Contents:** [Features](#features) · [Install](#install) · [How to use it](#how-to-use-it) · [Shortcuts](#shortcuts) · [Settings](#settings) · [Your data](#your-data) · [Troubleshooting](#troubleshooting) · [More documentation](#more-documentation)

## Features

### See which functions changed

Racoon has real parsers, built with [tree-sitter](https://tree-sitter.github.io), that find the functions where lines changed. Their purpose is to give you better context in both places where you review:

- **In the list of changes,** you see the names of the changed functions under each file, so you know what the agent touched before you open anything. A new file is a single row.
- **In the Racoon panel,** you see the whole function, with the changed lines marked, so you understand the change without looking for the code around it. In a function of more than 64 lines, you see only the parts that changed, and where in the function they are.

Functions next to each other get separate blocks wherever Racoon can tell them apart, so you can accept one and comment on the other.

There are parsers for JavaScript, TypeScript, Python, Go, Java, C, C++, C#, Rust, PHP and Ruby. In other languages you see the changed lines with a few around them. The parsers come with the extension and run on your computer. [More](docs/GUIDE.md#blocks-and-ok)

### Read only what is new

- **Ok is remembered:** a block you accepted comes back only if its code or its place changes, or if Racoon cannot be sure it is the same. [More](docs/GUIDE.md#blocks-and-ok)
- **Only the latest edits:** when the agent changes a block you already decided on, you see what is new since then, not the whole change again. [More](docs/GUIDE.md#the-next-round)
- **Requests you can follow:** see which of your comments led to changes, and ask again about the rest. [More](docs/GUIDE.md#the-next-round)

### Tell the agent exactly what you want

- **Comments** on a line, on a block or on the whole file. [More](docs/GUIDE.md#commenting)
- **One message for everything:** all your comments, each with its code, ready to paste. You can edit it, add general instructions or keep some comments for later. [More](docs/GUIDE.md#sending-the-message)
- **Your own code:** write the version you want, then send it to the agent or save it to the file. [More](docs/GUIDE.md#proposing-code)
- **Revert and undo:** put the old code back without asking the agent, and take back your decisions one by one. [More](docs/GUIDE.md#putting-the-old-code-back)

### Choose what to review

- **Any starting point:** uncommitted changes, everything not pushed yet, or everything since a commit. [More](docs/GUIDE.md#choosing-what-to-review)
- **Filters:** show only **Code**, **Docs**, **Data & Config** or **Media**, or make categories of your own. [More](docs/GUIDE.md#filtering-by-kind-of-file)
- **Ignore rules:** leave out files or folders with a right-click, or with patterns as in `.gitignore`. [More](docs/GUIDE.md#ignoring-files)
- **Ok in bulk:** accept a whole file or folder when you trust it. [More](docs/GUIDE.md#marking-many-blocks-ok)

### Read every file comfortably

- **Four views:** **Changes**, **Side by side**, **New** or **Old**. Switch with `Alt+L`. [More](docs/GUIDE.md#the-panel)
- **New files in one piece:** read them from top to bottom and press Ok once. You can still comment on each line or function. [More](docs/GUIDE.md#new-and-rewritten-files)
- **Markdown and CSV** as formatted text and real tables, with the changes marked. [More](docs/GUIDE.md#markdown)
- **More than text:** notebooks with their output, images with the changed parts marked, and sound, video, fonts and archives. [More](docs/GUIDE.md#kinds-of-files)

Everything works from the keyboard, and you can [change the shortcuts](#shortcuts).

## Install

You need VS Code 1.100 or newer, Git, and a project with a Git repository. Search for **Racoon** by **cataliiin** in the Extensions view, or run:

```powershell
code --install-extension cataliiin.racoon
```

If you have a `.vsix` file instead, choose **Install from VSIX…** from the `…` menu of the Extensions view.

> This is a preview. It is tested on Windows; on macOS and Linux it should work, but has not been tried much yet.

## How to use it

In short: read each block, press `Alt+A` if it is fine or `Alt+C` if it is not, then `Alt+M` to get one message for the agent. Repeat with what the agent changes.

> On macOS, use `Ctrl+Option` in place of `Alt`. Buttons show it as `⌃⌥`: `⌃⌥A` is `Ctrl+Option+A`.

### 1. Open the changes

Click the Racoon icon in the Activity Bar; its number is what you still have to review. Everything not committed yet is already there and updates on its own while the agent works.

**Has the agent already committed?** Choose **Review From…** above the list and pick the first commit to review. Racoon shows that commit and everything after it.

The list has up to three sections:

| Section | What is in it |
| --- | --- |
| **Changes** | What still needs you, with your progress |
| **Ok** | What you finished |
| **Ignored** | Files you chose not to review |

When you refresh, choose where the review starts or open the list for the first time, a raccoon takes its place for a few seconds and shows what was read and what it found. The work itself is faster, so click to skip the rest, or choose **Hide the Raccoon** from the `…` menu to never see it. When nothing is left to review, the raccoon sleeps there until new changes come.

Click a block to open it. A block is a piece of the change that you read at once: a function, or a few changed lines next to each other. A new file has blocks too, but one Ok covers them all.

### 2. Decide on each block

![The Racoon panel: one block to review, and one with proposed code](docs/images/panel.png)

| If you want to | Choose | Shortcut |
| --- | --- | --- |
| Accept it and go to the next one | **Ok** | `Alt+A` |
| Tell the agent what to change | **Comment on block** | `Alt+C` |
| Write the code yourself | **Propose code** | `Alt+P` |
| Put the old code back in the file | **Revert change** | `Alt+X` |
| Take back a decision | **Undo** | `Alt+U` |

`Alt+J` and `Alt+K` go to the previous and next block. To comment on a line, press the **+** next to it. To comment on the whole file, press `Alt+W`.

Comments and code are saved as drafts. The agent sees nothing until you send them.

The color of a block tells where it stands:

| Color | Status | Meaning |
| --- | --- | --- |
| Yellow | To review | You have not decided yet |
| Blue | Draft | It has a comment or code you did not send |
| Purple | Sent | You sent a request, and the block has not changed since |
| Green | Ok | You read it and it is fine |

**When you propose code,** you also choose where it goes. **Done** (`Alt+Enter`) keeps it as a draft for the agent. **Write to file** (`Ctrl+S`) saves it in the file right away, without the agent.

**To save time,** use the double check mark on a file or folder to mark all of it Ok, and right-click what you never want to review and choose **Ignore**.

### 3. Send the message

Press `Alt+M` to open **Review and Send**. Read the message, change what you like, then choose **Copy and mark as sent** (`Ctrl+Enter`) and paste it into the agent's chat.

![Review and Send: the message, with what goes into it on the right](docs/images/review-and-send.png)

The message is plain Markdown: your comments with the code they are about, then what the agent should leave alone.

````markdown
These are my review comments on the current changes. Handle each one by its number. If a comment only asks a question, answer it without changing code. Line numbers are from before you start editing.

## 1. `src/validate.ts` · validateOrder() · whole block, lines 3-5

**Comment:** Also reject an order without items.

**Change under review:**
```diff
 export function validateOrder(order: Order): boolean {
-  return order.items.length > 0;
+  return order.items.every((item) => item.quantity > 0);
 }
```

## Already verified

Leave these as they are. If something I ask for cannot be done without changing one, change only what is needed and tell me.

- `src/api/routes.ts` (all changes)
- `src/order.ts`: calcTotal()

---

For each number, say briefly what you changed, or why you did not.
````

### 4. Review the next round

Racoon shows what changed **since you last decided** on a block:

| What you did | What you see when the block changes |
| --- | --- |
| Commented | **Changed after your comment:** only what is new since then, next to your request |
| Ok | **Changed after Ok:** only what is new since then |
| Nothing yet | The whole change |

1. Once the agent is done, press `Alt+K`. It goes first to the blocks that changed after your comments.
2. Read what is new. **Show whole change** brings back the rest.
3. Press `Alt+A` for Ok, which also closes your request, or `Alt+C` to go on with it. The message then includes what you asked before.

Above the list you see how far it got, for example "4 of 6 open requests changed". Each request has its number from the message, such as **You asked #3**, so you can match it with the agent's reply.

That the code changed does not mean the request was met: only you can tell. Requests whose code did not change stay open. In the **Last message** tab of Review and Send, **Ask again** puts one in the next message and **Done** closes it.

You are finished when everything is in the **Ok** section. Commit as usual: Racoon never commits for you.

### Panel or editor

You can review in two places, with the same drafts and shortcuts:

- **In the Racoon panel,** all changed blocks of a file are one below the other. Best for reading quickly. The selector at the top, or `Alt+L`, shows the code as **Changes**, **Side by side**, **New** or **Old**; the last one is only for reading. Images, Markdown, notebooks and [other kinds of files](docs/GUIDE.md#kinds-of-files) are shown as what they are.
- **In the editor,** you see the whole file, with the actions above each block. Best when you need the surrounding code or IntelliSense.

![Reviewing in the editor: one block is Ok, the other gets new code written with IntelliSense and proposed to the agent](docs/images/editor.gif)

Switch between them with **Review in the Editor** and **Review in the Racoon Panel** on the **Changes** row.

### Good to know

- **Your files change only when you ask:** with **Write to file**, **Revert change**, **Delete file**, or by undoing one of these.
- **When in doubt, a block comes back.** Ok holds only for the same text in the same place.
- **An Ok block is finished.** To comment on it, choose **Undo** first.
- **Comments are never lost.** If the code leaves the review, the comment stays in the list until you close it.
- **Files you open yourself have no blocks in them.** Press `Alt+B` to show blocks in every changed file.

## Shortcuts

They work in the panel and in the editor, even while you type. On macOS, buttons use the usual symbols: `⌃` Control, `⌥` Option, `⇧` Shift, `⌘` Command, `⏎` Return.

**Moving around**

| Windows, Linux | macOS | Action |
| --- | --- | --- |
| `Alt+J` / `Alt+K` | `Ctrl+Option+J` / `K` | Previous / next block that is not Ok. Next goes first to blocks that changed after a comment |
| `Alt+Shift+J` / `Alt+Shift+K` | `Ctrl+Option+Shift+J` / `K` | Previous / next file with something to review |
| `Alt+O` | `Ctrl+Option+O` | In the panel, open the file. In the editor, compare with the old version |
| `Alt+L` | `Ctrl+Option+L` | In the panel, show the code another way |
| `Alt+I` | `Ctrl+Option+I` | In the panel, turn **Preview** on or off |
| `Alt+M` | `Ctrl+Option+M` | Review and Send, once you have a draft |
| `Alt+B` | `Ctrl+Option+B` | Show or hide blocks in editors |

**Deciding**

| Windows, Linux | macOS | Action |
| --- | --- | --- |
| `Alt+A` | `Ctrl+Option+A` | Ok, then go to the next block |
| `Alt+C` | `Ctrl+Option+C` | Comment on the selected lines, or else on the block |
| `Alt+W` | `Ctrl+Option+W` | Comment on the whole file |
| `Alt+P` | `Ctrl+Option+P` | Propose code |
| `Alt+X` | `Ctrl+Option+X` | Revert the change |
| `Alt+D` | `Ctrl+Option+D` | Delete the block's draft |
| `Alt+U` | `Ctrl+Option+U` | Undo |

**Writing**

| Windows, Linux | macOS | Action |
| --- | --- | --- |
| `Alt+Enter` | `Option+Enter` | Finish your code and keep it for the agent |
| `Ctrl+S` | `Cmd+S` | Write your code to the file |
| `Alt+Q` | `Ctrl+Option+Q` | Cancel what you just wrote |
| `Alt+O` | `Ctrl+Option+O` | From the panel, continue in the VS Code editor |
| `Ctrl+Enter` | `Cmd+Enter` | In a comment in the panel: done. In Review and Send: copy and mark as sent |
| `Esc` | `Esc` | Leave the text field in the panel. The draft stays |

To change one, choose **Keyboard Shortcuts** from the `…` menu of the list. The buttons then show your key. On Windows and Linux, avoid `Alt` with `F`, `E`, `S`, `V`, `G`, `R`, `T` or `H`: those open VS Code's menus.

## Settings

Choose **Settings** from the `…` menu of the list.

| Setting | What it does | Default |
| --- | --- | --- |
| `racoon.openInEditor` | Opens files from the panel over it (`fullWidth`) or next to it (`beside`) | `fullWidth` |
| `racoon.blocksInEditors` | Shows blocks only in files opened from Racoon (`fromRacoon`) or in every changed file (`always`) | `fromRacoon` |
| `racoon.blocksInList` | Shows the blocks of each file in the list. When off, the list has [only files](docs/GUIDE.md#only-files) | `true` |
| `racoon.navigateOkBlocks` | Previous and next also stop at Ok blocks and files | `false` |
| `racoon.contextLines` | Unchanged lines shown around a change in the panel, from 0 to 50. Affects only what you see; short functions are always shown whole, and the lines never go past the function or class of the change | `3` |
| `racoon.codeView` | How the panel shows code: `changes`, `sideBySide` or `new` | `changes` |
| `racoon.previewMarkdown` | Shows Markdown files as formatted text and CSV files as tables in the panel | `true` |
| `racoon.showRaccoon` | Shows the raccoon and its animations. When off, you always see the list at once | `true` |
| `racoon.shortcuts.showHints` | Shows shortcuts on buttons and in tooltips | `true` |
| `racoon.shortcuts.enabled` | Turns all Racoon shortcuts on or off | `true` |

## Your data

Your decisions, drafts and ignore rules are kept in VS Code's storage for the workspace, on your computer. [Categories](docs/GUIDE.md#filtering-by-kind-of-file) are in its storage for all workspaces. Nothing is added to the project, so nothing shows in `git status`, and your Git index is never touched.

Code reaches the agent only when you paste the message.

## Troubleshooting

**The list is empty, but the agent did change code.**
The changes are probably committed. Choose **Review From…** and pick the first commit you want to see. If files are missing, check the **Ignored** section and your `.gitignore`.

**Racoon asks to trust the folder.**
VS Code opened it in Restricted Mode. Racoon runs Git in your project, so it starts only after you choose **Trust This Folder…** in its list.

**Git refuses to work in the folder.**
It belongs to another user of the computer, which is common after reinstalling Windows or moving a disk. If the project is yours, choose **Copy Command** in the list, run it in a terminal, then choose **Look Again**. Racoon never changes your Git settings itself.

**There is nothing in my editor.**
Open the file from Racoon, or press `Alt+B` to show blocks in every changed file.

**A shortcut does nothing.**
Click inside the panel first: shortcuts act there only when it has the focus. Then check `racoon.shortcuts.enabled`, and look for another extension using the same key in **Keyboard Shortcuts**.

**The buttons show the wrong key.**
On a remote machine or in a separate VS Code profile, buttons show the default keys. Your own keys still work.

**Write to file refuses.**
Either the block changed since you wrote your version, the file has unsaved changes, or it is not regular UTF-8 text. Nothing was overwritten, and your draft is still there.

**A block I marked Ok is back.**
Its text or its place changed, or Racoon could not tell identical blocks apart. It prefers asking again to showing unread code as Ok.

**A file has no lines to read.**
Another program may be keeping it for itself, or it is over 20 MB. Racoon still lists it, so that you know it changed. In very long files the panel shows the first 20,000 lines; open the file in the editor for the rest.

**Racoon does not start.**
It needs Git: `git --version` in a terminal has to answer. On a new Mac, that command also offers to install it. Virtual workspaces are not supported. In a window with several folders, it uses the first one with a Git repository.

## More documentation

- **[User guide](docs/GUIDE.md):** each feature in detail, for when you want to know exactly how something behaves.
- **[Development](docs/DEVELOPMENT.md):** building, testing, architecture and the reasons behind the design.
- **[Changelog](CHANGELOG.md):** what is new in each version.

Found a problem, or missing something? [Open an issue](https://github.com/cataliiin/racoon/issues).

Racoon is free software, under the [GNU General Public License v3](LICENSE). Copyright (C) 2026 cataliiin. The licenses of the libraries it includes come with the extension, in `dist/licenses.txt`.
