# Racoon user guide

New here? Start with [Your first review](../README.md#your-first-review).

**Reviewing**
- [Blocks and their status](#blocks-and-their-status)
- [The list](#the-list)
- [Panel or editor](#panel-or-editor)
- [Choosing what to review](#choosing-what-to-review)

**Responding**
- [Commenting](#commenting)
- [Proposing code](#proposing-code)
- [Putting the old code back](#putting-the-old-code-back)
- [Undoing](#undoing)
- [Sending the message](#sending-the-message)
- [The next round](#the-next-round)

**Making it yours**
- [Filtering by kind of file](#filtering-by-kind-of-file)
- [Ignoring files](#ignoring-files)
- [Shortcuts](#shortcuts)
- [Settings](#settings)
- [Your data](#your-data)
- [Troubleshooting](#troubleshooting)

## Blocks and their status

A block is a group of neighbouring changed lines, with three unchanged lines around them. Changes with at most six unchanged lines between them share a block. A new file [is one piece, made of sections](#new-and-rewritten-files). Renames, binary files and permission changes concern the file as a whole, so they have no blocks inside: the file is a single row in the list, with a single card and a single comment.

| Status | Color | Meaning |
| --- | --- | --- |
| To review | Yellow | You have not decided yet |
| Draft | Blue | It has a comment or proposed code that was not sent |
| Sent | Purple | The agent has your request, and the block has not changed since |
| Ok | Green | You read it and it is fine |

**Ok is strict.** It holds only while the text is identical and in the same place. When Racoon cannot be sure, the block goes back to review. Committing does not lose your progress.

An Ok block is finished: to comment on it or propose code, choose **Undo** first.

### New and rewritten files

A new file is read from top to bottom, so it is one row in the list and one card in the panel, and it counts once. One **Ok file** covers all of it.

Inside it, each function is a **section**. A class of more than 60 lines has a section for each method. In tests it is each `describe` or `it`, and in Markdown each chapter. Other files, such as CSS, SQL or JSON, are a single section. Racoon finds the names by reading the text, in most popular languages; where it does not recognize one, the section is only longer or has no name.

Point at one, and its name shows up at the top right with **Comment** and **Propose code**. From the keyboard, `Alt+J` and `Alt+K` go to the previous and next section, and `Alt+C` and `Alt+P` are about the highlighted one. In the editor, the same actions are above each section. You can comment on as many as you like. The agent gets only the code of each, and the comments show up under the file in the list.

- With comments in the file, the button says **Ok the rest**: what you did not comment on is Ok, and the sections with a comment stay open until the agent has changed them.
- When the agent changes a file that was Ok, only the sections that changed come back. The others stay folded in a single row, and **Show** opens them.
- **Delete file** (`Alt+X`) takes the whole file out of the project, and Undo brings it back with your comments.

**An edited file works the same way when it was almost completely rewritten**: more than 75% of its old lines are gone, and more than 75% of its current lines are new. The list and the card then say **rewritten file**. What is different from a new file:

- Each section shows a function next to its old version, in the view you chose. Deleted functions have a section too. Functions that did not change are left out, and the card says how many lines they have.
- **Revert file** (`Alt+X`) puts the whole old version back. Undo brings the change back, with your comments.
- If later edits take the file under 75%, it goes back to blocks, and what was Ok may have to be read again.

Notebooks keep a card for each cell.

## The list

The Racoon view in the Activity Bar has up to three sections:

- **Changes:** what still needs you, with your progress and where the review starts from.
- **Ok:** what you finished. A half-reviewed file appears in both sections, each with its own blocks.
- **Ignored:** files your [ignore rules](#ignoring-files) cover. It shows up only when there are any.

Blocks to review have a yellow square: `+` for new code, `−` for deleted, `•` for modified. Generated files, such as lockfiles, come last.

The buttons on the **Changes** row open Review and Send (when you have drafts), choose where the review starts, [filter by kind of file](#filtering-by-kind-of-file), switch between panel and editor, switch between folders and a flat list, and refresh.

### Marking many blocks Ok

When you trust a whole change, use the double check mark on a file or folder. You can also select several rows with `Ctrl` or `Shift` and press `Alt+A`. For lockfiles and the like, choose **Ok All Generated Files** from the `…` menu.

Blocks with an unsent draft are skipped, so nothing you wrote is lost. To go back, use **Undo** in the notification, **Undo Ok** on a row, or **Undo All Ok** on the section. None of these touch your files.

## Panel or editor

You can review in two places, with the same drafts, statuses and shortcuts. Switch with **Review in the Editor** and **Review in the Racoon Panel** on the **Changes** row.

### In the panel

The panel shows all the changed blocks of a file, one below the other. Best for reading quickly.

Shortcuts act on one block, the **active card**: it has a frame in the color of its status and a filled **Ok** button. On the other cards the key hints are faded. When you work elsewhere in VS Code, the frame gets thinner and all hints fade.

The selector at the top changes how the code is shown, for all blocks. `Alt+L` goes to the next view:

| View | What you see | Good for |
| --- | --- | --- |
| **Changes** | Deleted lines in red and added lines in green, one below the other | Seeing exactly what changed |
| **Side by side** | The old code on the left, the new code on the right | Rewritten code |
| **New** | Only the code as it is now | Reading it as finished code |
| **Old** | Only the code as it was | Remembering how it worked |

In **New** and **Old**, changed lines have a colored bar, and a note such as "2 lines deleted here" marks what the view leaves out. Racoon remembers your choice.

While a file still has something to review, its Ok blocks are folded; click one to open it. A file where everything is Ok opens unfolded.

#### Markdown

Markdown files are shown formatted, with headings, lists, tables and code the way readers will see them. This works in all four views: **Changes** marks what was removed and added, **Side by side** puts the two versions next to each other, and **New** and **Old** show one of them. Blocks, comments and Ok work as before.

Untick **Preview** at the top, or press `Alt+I`, to see the source instead. Racoon remembers your choice, and other files are not affected.

- Some changes do not show in formatted text, such as a paragraph split over other lines. The card then says how many lines are concerned; untick **Preview** to see them.
- A changed link or image shows its address. For the others, hold the mouse over them. Links do not open from here and images are not loaded.

#### CSV

CSV and TSV files have **Preview** too: the rows of the block as a table, with the line of each row on the left and the names of the columns on top, wherever the block is in the file.

- In a changed row only the changed cells are marked. **Changes** shows the old value before the new one: `10 → 12`.
- An added or deleted column is marked as a column, so its rows do not all look changed. A renamed column shows both names.
- What a table does not show, such as other quotes or another separator, is counted under it; untick **Preview** to see it.
- The first row gives the names only when none of its cells is a number.
- When a quote in the file never ends, there is no **Preview**, because nobody can tell where the cells are.

#### Jupyter notebooks

In an `.ipynb` file each changed cell is a block of its own, with the code or the text the way you type it, not the way the file saves it. Markdown cells also have a **Preview**.

- **Output** is under the code: printed text, results, errors and pictures, old next to new. It is folded when it did not change. HTML and interactive results are not run; the card says when they changed.
- **Cell settings** appear when they changed, such as tags. The settings of the whole notebook, such as the language version, have their own block.
- **Only run again** gathers the cells with the same code and the same output, where only the run number, the run time or the way the file is saved is different.
- **Open in editor** opens the notebook at that cell. **Propose code** is not available for cells, and **Revert change** is missing where the change cannot be put back alone, as with a cell added at the end.
- The message for the agent quotes the code of the cell.

Deleted notebooks, those over 5 MB and those that are not saved with each cell on its own lines are shown as plain text.

#### Images

The card of an image shows the image itself, with its size. When there is an older version, the same four ways apply:

- **Changes**: both versions, with the changed parts marked in pink on the new one
- **Side by side**: both versions, without marks
- **New** and **Old**: only one of them, larger

PNG, JPEG, GIF, WebP, AVIF, BMP and ICO files are shown this way. An SVG is also code, so it has a preview at the top and its blocks below. Images over 20 MB are not shown.

#### Sound and video

Sound and video files have players on their card, with the length, the size of the picture and the size of the file. With two versions, **Changes** also says how the length or the picture changed, and **New** and **Old** show only one. Starting one player stops the other.

VS Code cannot play every format. It knows MP3, WAV, FLAC, OGG with Vorbis, MP4 with H.264, and WebM with VP8 and Vorbis. It does not know VP9, AV1, H.265, Opus or AAC, so MP4 videos with AAC sound play in silence; the card then says so. For what does not play, use another player. Files over 50 MB are not loaded.

#### Fonts

The card of a TTF, OTF, WOFF or WOFF2 font shows a few lines written with it, its name, version and number of glyphs, and a list of all its characters. Letters the font does not have are faded and underlined with dots.

With two versions, **Changes** also lists the removed characters, the added ones, and those that are drawn differently, old next to new. The spacing between certain pairs of letters and other finer rules are not compared.

#### Archives

The card of a ZIP archive lists the files inside, with their size. The same goes for the formats built on it: JAR, WAR, EAR, AAR, APK, VSIX, NUPKG, WHL and XPI. Nothing is unpacked.

With two versions, **Changes** lists only the files that were added, deleted or changed inside, and says how many are the same. It does not show what changed in them. The other views show the full lists. In encrypted archives, a file with the same size may be marked as **encrypted** when nothing tells whether its content changed. Archives over 50 MB are not read.

### In the editor

![A block highlighted in the editor, with its actions above](images/editor.png)

You see the whole file, with blocks highlighted and their actions above them. Best when you need the surrounding code or IntelliSense. The arrows and the status bar move between blocks, and clicking the position in the status bar lists them all. Comparing with the old version and commenting on the whole file are at the top right.

Deleted and binary files always open in the panel.

### Keeping your editors clean

Files you open yourself have nothing from Racoon in them. Only files opened from Racoon show blocks, until you close them. `Alt+B` shows blocks in every changed file; press it again to hide them everywhere. Racoon remembers your choice.

## Choosing what to review

By default you review what is not committed yet, new files included. **Review From…** offers more:

- **Everything not pushed yet:** all commits that are not on the server, in one click.
- **A commit:** that one and everything after it.

Uncommitted changes are always included. The starting point stays the same when the agent makes more commits.

## Commenting

Press `Alt+C` to comment on a block, or `Alt+W` to comment on the whole file. Say what should change, in your own words.

In the panel, comments are saved as you type. In the editor, choose **Save Draft**, because VS Code does not tell extensions about text still in a comment box.

If the code changes while your comment is still a draft, Racoon warns you. If its block leaves the review, the comment [stays in the list](#comments-without-a-block). It is never dropped.

## Proposing code

Press `Alt+P` to write your own version of a block. When you finish, you choose where it goes:

| In the panel | In the editor | Result |
| --- | --- | --- |
| **Done** `Alt+Enter` | **Propose to Agent** `Alt+Enter` | A draft for the agent. Your file stays as it was |
| **Write to file** `Ctrl+S` | **Write to File** `Ctrl+S` | Saved to the file now, without the agent. The block becomes Ok |
| **Cancel** `Alt+Q` | **Cancel** `Alt+Q` | Discards what you just wrote |

If the block also holds changes that are not yours, it stays to be reviewed after you write to the file.

To let the agent adapt your version, say so in a comment on the same block.

### Starting from the old code

In the panel, choose above the editor what to **Start from**: **Old code** or **New code**. It is the new code at first, or the old one if you are in the **Old** view.

For code that was only added, the old code is the lines around it, as they were without it. The choice is missing where nothing was there before, as in a new file.

You can switch at any time. Only the block is replaced: the lines around it stay as they are, and `Ctrl+Z` brings back what you had.

Whichever you start from, your version replaces the code that is in the file now. Leaving the old code as it is asks the agent to put it back.

### Changing code around the block

Your version can reach beyond the block, for example to add an import:

- **In the panel,** **Extend** opens a list of how far to go, above or below.
- **In the editor,** change anything in the file. Above the block you see, for example, **+2 changes elsewhere**; click it to go through them.

The list depends on where you are: the start or the end of the function you are in, the function next to it, 10 lines, or the start or the end of the file. A function with more than 40 lines left comes in parts, for example **Part of loadBill()**, 40 of 120 lines.

**Collapse** leaves only the block in the panel's editor. What you changed around it is kept and still goes to the agent; **+2 changes elsewhere** brings those lines back.

Changed lines are marked orange. The agent gets only the lines you changed, as a separate change to the same file. For changes in other files, use a comment.

### The small editor and the real one

The panel's editor has syntax colors, word suggestions, search, multiple cursors and the usual editing keys. It has no IntelliSense or error checking. **Continue in VS Code editor** (`Alt+O`) moves your text to the real editor, which has both.

## Putting the old code back

**Revert change** (`Alt+X`) takes a change out of the file without asking the agent: added code goes away and deleted code returns. The block counts as done, and the message tells the agent what you removed, so it does not make the change again.

- A [new file](#new-and-rewritten-files) is deleted, a rewritten one gets its whole old version back, and a deleted file comes back whole.
- If you also edited the block yourself, the button reads **Revert all, my edit too**. To remove only your part, use **Undo my edit**.

**Bring change back** restores the change and its draft, as long as that place in the file is the same and you have not committed since.

## Undoing

`Alt+U` undoes the decision on the current block, or your last decision if this block has none. That includes Ok, reverted changes, deleted drafts, and code you wrote to the file.

Racoon never overwrites code that changed in the meantime. If it cannot undo safely, it tells you and leaves the file alone.

## Sending the message

`Alt+M` opens **Review and Send** once you have a draft. The **Message** tab shows it the way the agent will read it, and you can edit your comments and code right there. **Plain text** shows exactly what will be copied.

**Adjust the message**

- **General instructions** apply to everything, for example "Run the tests when you are done." Turn on **Reuse in the next messages** to keep them.
- **Include in the message** chooses whether to quote the current code, list what not to change, and ask for brief replies.
- **Send later** moves a comment to the **Saved for later** tab.
- **Edit a copy** opens the text in an editor for changes by hand.
- **Delete all…** removes every unsent draft, including those saved for later. It asks first and can be undone.

**Copy it**

- **Copy and mark as sent** (`Ctrl+Enter`) copies the message and starts a new round. **Undo sending** turns the comments back into drafts, until you close the project.
- **Copy only** copies the message and changes nothing.

To skip this screen, run **Racoon: Copy Message and Mark as Sent** from the Command Palette.

## The next round

When the agent changes a block you commented on, it comes back to review with your request and the earlier code above it.

The **Last message** tab in Review and Send shows the whole text you sent, and **Copy again** puts it back on the clipboard. Next to it are the open requests, and the tab shows how many there are. **Ask again** puts one in the next message, and **Done** closes it.

### Comments without a block

The code you commented on can leave the review: it was committed, you chose another starting point, or the change was taken out. Your comment then gets a row of its own under the file, which tells what became of the code:

| The row says | Meaning |
| --- | --- |
| still in the file, line 42 | The code is as it was, only not among the changes you are reviewing |
| changed since, now at line 42 | It was rewritten, and the new version is not in the review either |
| no longer in the file | It was rewritten or removed, and Racoon cannot tell where |

Click the row to see your comment and the code you wrote it about. **Go to code** opens the file at that line, when there is one. Choose **Done** if a request is settled, or **Ask again** if it is not. Racoon does not decide this for you: that the code changed does not mean it changed the way you asked.

An open request stays until you choose, even after you send other messages. `Alt+U` takes back **Done**. If the block comes back to the review, the comment goes back under it.

## Filtering by kind of file

When a change mixes code with documentation, data and images, you can look at one kind at a time. Choose the filter button on the **Changes** row, then tick one or more categories. The list follows every tick, and with nothing ticked you see all files.

While a filter is on:

- The first row of the list names the categories and says how many blocks are hidden. Its `×` shows all files again.
- Moving to the next block or file stays inside the filter. When nothing is left there, Racoon says how much is still hidden.
- **Ok All Generated Files** and **Undo All Ok** touch only the files you see.
- Your progress still counts everything. Oks, comments and the message for the agent stay as they are.

The filter goes away when you change where the review starts, and when you close VS Code.

### Categories

Racoon comes with **Code**, **Docs**, **Data & Config** and **Media**. A file can be in several, and **Other** holds what none of them catches. Categories are the same in all your projects and are kept outside them.

Choose **Edit Categories** from the `…` menu to change any of them, the built-in ones too. You can add, rename, reorder and delete categories. Each one has rules written like in `.gitignore`, except that what matches is *in* the category:

```gitignore
*.proto
/api/
!/api/old/
```

Rules are saved as you type. Next to them you see which files of your review they catch; click a rule there to find it. Unlike in `.gitignore`, `*.png` also matches `Logo.PNG`.

- **Reset to default** brings back the rules a built-in category came with. Those you never edited get better with new versions of Racoon.
- For a quick rule, right-click a file or folder in the list and choose **Add to Category…**

## Ignoring files

Right-click a file or folder and choose **Ignore**. It moves to the **Ignored** section and no longer needs a review. Click a file there to see its changes, or choose **Stop Ignoring** to bring it back with the Oks it had.

Files left out by the project's `.gitignore` never show up in Racoon, so you do not have to repeat those rules. Files that are in Git anyway do show up.

For patterns, choose **Edit Ignore Rules** from the `…` menu. The syntax is that of `.gitignore`, and rules apply when you save:

```gitignore
dist/
*.g.dart
!important.g.dart
```

The rules are yours alone. They are kept outside the project, so they do not show in `git status` or reach your colleagues.

- A file with comments stays in the list until you close them, even if a rule covers it.
- As in Git, you cannot make an exception inside an ignored folder. Write `/dist/*` instead of `/dist/`, then `!/dist/file.ts`.

## Shortcuts

They work in the panel and in the editor, even while you type.

**Moving around**

| Windows, Linux | macOS | Action |
| --- | --- | --- |
| `Alt+J` / `Alt+K` | `Ctrl+Option+J` / `K` | Previous / next block that is not Ok, or section of a new or rewritten file |
| `Alt+Shift+J` / `Alt+Shift+K` | `Ctrl+Option+Shift+J` / `K` | Previous / next file with something to review |
| `Alt+O` | `Ctrl+Option+O` | In the panel, open the file. In the editor, compare with the old version |
| `Alt+L` | `Ctrl+Option+L` | In the panel, show the code another way |
| `Alt+I` | `Ctrl+Option+I` | In the panel, turn **Preview** on or off |
| `Alt+M` | `Ctrl+Option+M` | Review and Send |
| `Alt+B` | `Ctrl+Option+B` | Show or hide blocks in editors |

**Deciding**

| Windows, Linux | macOS | Action |
| --- | --- | --- |
| `Alt+A` | `Ctrl+Option+A` | Ok, then go to the next block |
| `Alt+C` | `Ctrl+Option+C` | Comment on the block or section |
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

### Changing a shortcut

Choose **Keyboard Shortcuts** from the `…` menu of the list. A change applies in both the panel and the editor, and the buttons show your key.

On Windows and Linux, avoid `Alt` with `F`, `E`, `S`, `V`, `G`, `R`, `T` or `H`: those open VS Code's menus.

## Settings

Choose **Settings** from the `…` menu of the list.

| Setting | What it does | Default |
| --- | --- | --- |
| `racoon.openInEditor` | Opens files from the panel over it (`fullWidth`) or next to it (`beside`) | `fullWidth` |
| `racoon.blocksInEditors` | Shows blocks only in files opened from Racoon (`fromRacoon`) or in every changed file (`always`) | `fromRacoon` |
| `racoon.navigateOkBlocks` | Previous and next also stop at Ok blocks and files | `false` |
| `racoon.contextLines` | Unchanged lines shown around a change in the panel, from 0 to 50. Affects only what you see | `3` |
| `racoon.codeView` | How the panel shows code: `changes`, `sideBySide`, `new` or `old` | `changes` |
| `racoon.previewMarkdown` | Shows Markdown files as formatted text and CSV files as tables in the panel, in every view | `true` |
| `racoon.shortcuts.showHints` | Shows shortcuts on buttons and in tooltips | `true` |
| `racoon.shortcuts.enabled` | Turns all Racoon shortcuts on or off | `true` |

## Your data

Your decisions, drafts and ignore rules are kept in VS Code's storage for the workspace, on your computer. Categories are in its storage for all workspaces. Nothing is added to the project, and your Git index is never touched.

Files change only when you ask for it: by writing your code to a file, reverting a change, or undoing one of these.

## Troubleshooting

**The list is empty, but the agent did change code.**
The changes are probably committed. Choose **Review From…** and pick the first commit you want to see. If files are missing, check the **Ignored** section and your `.gitignore`.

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
It runs Git in your project, so the workspace has to be trusted. Virtual workspaces are not supported. In a window with several folders, it uses the first one with a Git repository.
