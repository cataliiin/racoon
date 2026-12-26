# Racoon user guide

Each feature in detail. To install Racoon and learn how to use it, start with the [README](../README.md#how-to-use-it); [shortcuts](../README.md#shortcuts), [settings](../README.md#settings) and [troubleshooting](../README.md#troubleshooting) are there too. Keys are given for Windows and Linux; on macOS, use `Ctrl+Option` in place of `Alt`, and `Cmd` in place of `Ctrl`.

**Reading changes**
- [Blocks and Ok](#blocks-and-ok)
- [New and rewritten files](#new-and-rewritten-files)
- [The list](#the-list)
- [Choosing what to review](#choosing-what-to-review)
- [The panel](#the-panel)
- [The editor](#the-editor)
- [Kinds of files](#kinds-of-files)

**Responding**
- [Commenting](#commenting)
- [Proposing code](#proposing-code)
- [Putting the old code back](#putting-the-old-code-back)
- [Undoing](#undoing)
- [Sending the message](#sending-the-message)
- [The next round](#the-next-round)

**Leaving files out**
- [Filtering by kind of file](#filtering-by-kind-of-file)
- [Ignoring files](#ignoring-files)

## Blocks and Ok

**When a change is inside a function of up to 64 lines, the block is the whole function**, with the comment above it. The changed lines are marked, and several changes in the same function are read, marked Ok and reverted together. In a class, that is each method; in tests, each `it` or `test`.

**A block is about one function**, so your Ok or comment never covers its neighbours by accident. A new or deleted function has its own block too, even right next to one that changed. Git compares only lines, so in such places Racoon compares each function again with its own old version, found by name.

**Everywhere else a block is a group of neighbouring changed lines**, with up to three unchanged lines around them. Changes with at most four unchanged lines between them share a block, unless they are in different functions. This is how you see:

- Longer functions, and code outside functions.
- Functions of one or two lines.
- Deleted functions, each on its own.
- Languages other than JavaScript, TypeScript, Python, Go, Java, C, C++, C#, Rust, PHP and Ruby.
- The few C and C++ files with so many macros that their functions cannot be told apart.

Functions stay together in one block only when it is not clear which became which: one was renamed and others are next to it, or most of its code moved to a new one. Then you see what Git shows.

**The parts of a long function** say so next to its name, for example **change 1 of 3** and **lines 91-99 of a 156-line function**. Each part is marked Ok on its own.

**The line numbers are those of the change**, from its first line to its last, without the unchanged lines around it. Deleted code is, for example, **after line 3**.

**The lines around stop where the title does.** A block named after a function, class or type never starts or ends with the code next to it. If the start of the function is in sight, so is the comment right above it. What was deleted as a whole has no lines around at all. Code that is in no function keeps its three lines, and so do the languages not listed above.

A function that grows over 64 lines, or gets back under them, changes its block and has to be read again. In Python and Ruby, so do the functions of a file saved with a syntax error.

Renames, binary files and permission changes concern the file as a whole: the file is a single row in the list, with a single card and a single comment.

**Ok is strict.** It holds only while the text is identical and in the same place. When Racoon cannot be sure, the block goes back to review. Committing does not lose your progress.

## New and rewritten files

A new file is read from top to bottom, so it is one row in the list and one card in the panel, and it counts once. One **Ok file** covers all of it.

Inside it, each function is a block of its own. A class of more than 60 lines has a block for each method. In tests it is each `describe` or `it`, in C++ each `TEST`, and in Markdown each chapter. Other files, such as CSS, SQL or JSON, are a single block. Racoon recognizes functions in most popular languages; where it does not, the block is only longer or has no name.

Comments here are mostly about lines: click a line to choose it, then press the **+** or `Alt+C`. [More about lines](#comments-on-lines)

Point at a block to see where it starts and ends: the bar on its side gets wider, and **Comment on block** and **Propose code** show up faded in its corner. They follow you when you scroll through a long block. From the keyboard, `Alt+J` and `Alt+K` go to the previous and next block, and with no line chosen, `Alt+C` and `Alt+P` are about the block with the full bar. In the editor, the same actions are above each block. You can comment on as many as you like. The agent gets only the code of each, and the comments show up under the file in the list.

- With comments in the file, the button says **Ok the rest**: what you did not comment on is Ok, and the blocks with a comment stay open until the agent has changed them.
- When the agent changes a file that was Ok, only the blocks that changed come back. The others stay folded in a single row, and **Show** opens them.
- **Delete file** (`Alt+X`) takes the whole file out of the project, and Undo brings it back with your comments.

**An edited file works the same way when it was almost completely rewritten**: more than 75% of its old lines are gone, and more than 75% of its current lines are new. The list and the card then say **rewritten file**. What is different from a new file:

- Each block shows a function next to its old version, in the view you chose. Deleted functions have a block too. Functions that did not change are left out, and the card says how many lines they have.
- **Revert file** (`Alt+X`) puts the whole old version back. Undo brings the change back, with your comments.
- If later edits take the file under 75%, each block is marked Ok on its own again, and what was Ok may have to be read again.

Notebooks keep a card for each cell.

## The list

A half-reviewed file appears both in **Changes** and in **Ok**, each time with its own blocks. **Ignored** shows up only when your [ignore rules](#ignoring-files) cover something.

Blocks to review have a yellow square: `+` for new code, `−` for deleted, `•` for modified. Generated files, such as lockfiles, come last.

The buttons on the **Changes** row open Review and Send (when you have drafts), choose where the review starts, [filter by kind of file](#filtering-by-kind-of-file), switch between panel and editor, switch between folders and a flat list, and refresh.

### Only files

With many changes, the blocks make the list long. Choose **Show Only Files** from the `…` menu, or turn off `racoon.blocksInList`, to have one row for each file. **Show Blocks Under Files** brings the blocks back.

- A click on a file opens its first block that is not Ok, in the panel or in the editor, whichever you use. In the **Ok** section, it opens the first one that is Ok.
- The row says what the blocks would, for example **3 of 5 blocks left · 1 changed after your comment · 1 draft**. Hold the mouse over it when there is no room for all of it.
- The icon is that of a block: a yellow square while there is code to read, then blue for drafts to send and purple for sent requests.
- When you go to the next block, its file is selected in the list.
- [Comments without a block](#comments-without-a-block) and reverted changes keep their rows under the file.

The double check mark on a file marks all its blocks Ok, also those you have not opened. When there are several, a notification says how many, and its **Undo** takes them back.

### Marking many blocks Ok

When you trust a whole change, use the double check mark on a file or folder. You can also select several rows with `Ctrl` or `Shift` and press `Alt+A`.

Blocks with an unsent draft are skipped, so nothing you wrote is lost. To go back, use **Undo** in the notification, **Undo Ok** on a row, or **Undo All Ok** on the section. None of these touch your files.

## Choosing what to review

By default you review what is not committed yet, new files included. **Review From…** offers more:

- **Everything not pushed yet:** all commits that are not on the server, in one click.
- **A commit:** that one and everything after it.

The title says what the highlighted row would review, and a check mark shows what you review now. Type to search by message, author or hash.

Uncommitted changes are always included. The starting point stays the same when the agent makes more commits.

## The panel

Shortcuts act on one block, the **active card**: it has a frame in the color of its status and a filled **Ok** button. On the other cards the key hints are faded. When you scroll the active card out of sight, no card is active anymore, so a shortcut cannot act on something you do not see. Click a card, or press `Alt+K`, to choose one. When you work elsewhere in VS Code, the frame gets thinner and all hints fade.

The selector at the top changes how the code is shown, for all blocks. `Alt+L` goes to the next view:

| View | What you see | Good for |
| --- | --- | --- |
| **Changes** | Deleted lines in red and added lines in green, one below the other | Seeing exactly what changed |
| **Side by side** | The old code on the left, the new code on the right | Rewritten code |
| **New** | Only the code as it is now | Reading it as finished code |
| **Old** | Only the code as it was | Remembering how it worked |

In **New** and **Old**, changed lines have a colored bar, and a note such as "2 lines deleted here" marks what the view leaves out. Racoon remembers your choice, except for **Old**.

**Old is only for reading.** Everything you decide is about the code of now, which you do not see there. So the buttons are gone, your comments can be read but not changed, and a shortcut such as `Alt+A` does nothing except light up the note at the top. **Back to current code** returns to the view you came from, and the next file opens in it too.

After the last block, **Next file** opens the next one that has something to review.

While a file still has something to review, its Ok blocks are folded; click one to open it. A file where everything is Ok opens unfolded.

## The editor

![A block highlighted in the editor, with its actions above](images/editor.png)

Only the changed lines are highlighted, and the actions are right above the first one. The rest of the block still counts: with the cursor anywhere in it, the shortcuts are about that block. Deleted code leaves a mark at the end of a line; point at it to read the old lines.

The arrows above a block and the status bar move between blocks, and clicking the position in the status bar lists them all. Comparing with the old version and commenting on the whole file are at the top right.

Deleted and binary files always open in the panel.

### Keeping your editors clean

Files you open yourself have nothing from Racoon in them. Only files opened from Racoon show blocks, until you close them. `Alt+B` shows blocks in every changed file; press it again to hide them everywhere. Racoon remembers your choice.

## Kinds of files

The panel shows these files as what they are, not only as text. Blocks, comments and Ok work as everywhere else.

### Markdown

Markdown files are shown formatted, with headings, lists, tables and code the way readers will see them. This works in all four views: **Changes** marks what was removed and added, **Side by side** puts the two versions next to each other, and **New** and **Old** show one of them.

Untick **Preview** at the top, or press `Alt+I`, to see the source instead. Racoon remembers your choice, and other files are not affected.

- Some changes do not show in formatted text, such as a paragraph split over other lines. The card then says how many lines are concerned; untick **Preview** to see them.
- A changed link or image shows its address. For the others, hold the mouse over them. Links do not open from here and images are not loaded.

### CSV

CSV and TSV files have **Preview** too: the rows of the block as a table, with the line of each row on the left and the names of the columns on top, wherever the block is in the file.

- In a changed row only the changed cells are marked. **Changes** shows the old value before the new one: `10 → 12`.
- An added or deleted column is marked as a column, so its rows do not all look changed. A renamed column shows both names.
- What a table does not show, such as other quotes or another separator, is counted under it; untick **Preview** to see it.
- The first row gives the names only when none of its cells is a number.
- When a quote in the file never ends, there is no **Preview**, because nobody can tell where the cells are.

### Jupyter notebooks

In an `.ipynb` file each changed cell is a block of its own, with the code or the text the way you type it, not the way the file saves it. Markdown cells also have a **Preview**.

- **Output** is under the code: printed text, results, errors and pictures, old next to new. It is folded when it did not change. HTML and interactive results are not run; the card says when they changed.
- **Cell settings** appear when they changed, such as tags. The settings of the whole notebook, such as the language version, have their own block.
- **Only run again** gathers the cells with the same code and the same output, where only the run number, the run time or the way the file is saved is different.
- **Open in editor** opens the notebook at that cell. **Propose code** is not available for cells, and **Revert change** is missing where the change cannot be put back alone, as with a cell added at the end.
- The message for the agent quotes the code of the cell.

Deleted notebooks, those over 5 MB and those that are not saved with each cell on its own lines are shown as plain text.

### Images

The card of an image shows the image itself, with its size. When there is an older version, the same four ways apply:

- **Changes**: both versions, with the changed parts marked in pink on the new one
- **Side by side**: both versions, without marks
- **New** and **Old**: only one of them, larger

PNG, JPEG, GIF, WebP, AVIF, BMP and ICO files are shown this way. An SVG is also code, so it has a preview at the top and its blocks below. Images over 20 MB are not shown.

### Sound and video

Sound and video files have players on their card, with the length, the size of the picture and the size of the file. With two versions, **Changes** also says how the length or the picture changed, and **New** and **Old** show only one. Starting one player stops the other.

VS Code cannot play every format. It knows MP3, WAV, FLAC, OGG with Vorbis, MP4 with H.264, and WebM with VP8 and Vorbis. It does not know VP9, AV1, H.265, Opus or AAC, so MP4 videos with AAC sound play in silence; the card then says so. For what does not play, use another player. Files over 50 MB are not loaded.

### Fonts

The card of a TTF, OTF, WOFF or WOFF2 font shows a few lines written with it, its name, version and number of glyphs, and a list of all its characters. Letters the font does not have are faded and underlined with dots.

With two versions, **Changes** also lists the removed characters, the added ones, and those that are drawn differently, old next to new. The spacing between certain pairs of letters and other finer rules are not compared.

### Archives

The card of a ZIP archive lists the files inside, with their size. The same goes for the formats built on it: JAR, WAR, EAR, AAR, APK, VSIX, NUPKG, WHL and XPI. Nothing is unpacked.

With two versions, **Changes** lists only the files that were added, deleted or changed inside, and says how many are the same. It does not show what changed in them. The other views show the full lists. In encrypted archives, a file with the same size may be marked as **encrypted** when nothing tells whether its content changed. Archives over 50 MB are not read.

## Commenting

Press `Alt+C` to comment on a block, or `Alt+W` to comment on the whole file. Say what should change, in your own words. Every comment says what it is about, for example **Whole block · validateOrder()**, **Line 42 · validateOrder()** or **Whole file**.

In the panel, comments are saved as you type. In the editor, choose **Save Draft**, because VS Code does not tell extensions about text still in a comment box.

If the code changes while your comment is still a draft, Racoon warns you. If its block leaves the review, the comment [stays in the list](#comments-without-a-block). It is never dropped.

### Comments on lines

Point at a line and press the **+** next to its number. To comment on more lines, drag the **+** over them. The comment stays right under its lines, and a block can have as many as you like, next to the one about the whole block.

| | In the panel | In the editor |
| --- | --- | --- |
| Which lines | Those of a block, deleted ones too | Any line of a changed file, also between blocks |
| From the keyboard | `Enter` in the code chooses a line, the arrows move it and `Shift` adds more. `Enter` or `Alt+C` opens the comment, `Esc` lets go | Select the lines, then `Alt+C`. Between blocks, `Alt+C` is about the line of the cursor |
| Without the **+** | Click a line number, then `Shift`+click another one. In a new or rewritten file, click anywhere on the line | |

- `Alt+C` is about the selected lines when there are any, and about the block otherwise.
- Ok, proposed code and the status stay with the block: one draft on a line makes the whole block a draft.
- A comment covers the lines of a single block. If you select lines from two, it keeps those in the block with most of them, and says so.
- A comment on lines that did not change has a row of its own under the file, marked **not changed**. It adds nothing to review. If the agent then changes those lines, it moves to their new block.
- When the code around changes, the comment goes along with its lines. If they are gone, it is about the whole block and says **was on line 42**.
- There is no **+** in formatted previews and in notebook cells, or on a block that is Ok.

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

In the panel, choose above the editor what to **Start from**: **Old code** or **New code**. It is the new code at first.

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

`Alt+U` takes back your last decision, wherever it was, then the one before it. It goes to the block and the status bar says what was undone. That includes Ok, reverted changes, deleted drafts, and code you wrote to the file.

To take back an older decision, go to its block and click its own button, such as **Undo Ok**.

Racoon never overwrites code that changed in the meantime. If it cannot undo safely, it tells you and leaves the file alone.

## Sending the message

`Alt+M` opens **Review and Send** once you have a draft. The **Message** tab shows it the way the agent will read it, and you can edit your comments and code right there. **Plain text** shows exactly what will be copied.

**Adjust the message**

- **General instructions** apply to everything, for example "Run the tests when you are done." Turn on **Reuse in the next messages** to keep them.
- **Include in the message** chooses whether to quote the code, list what not to change, and ask for brief replies. When every change in a folder is Ok, the list names the folder instead of each file.
- **Send later** moves a comment to the **Saved for later** tab.
- **Edit a copy** opens the text in an editor for changes by hand.
- **Delete all…** removes every unsent draft, including those saved for later. It asks first and can be undone.

**What the agent gets**

- Each comment comes before the code it is about. Changed code is written as a diff, so the agent sees what was there before.
- A comment on lines quotes exactly those lines, then a few around them.
- When your proposed code keeps most of the block, only the difference is sent. Otherwise your version is sent whole.
- Code of more than 30 lines is shortened, because the agent can read the file. Deleted lines are always there.
- What you marked Ok should stay as it is. If the agent has to change it anyway, it is asked to tell you.

**Copy it**

- **Copy and mark as sent** (`Ctrl+Enter`) copies the message and starts a new round. **Undo sending** turns the comments back into drafts, until you close the project.
- **Copy only** copies the message and changes nothing.

To skip this screen, run **Racoon: Copy Message and Mark as Sent** from the Command Palette.

## The next round

When a block changes after you commented on it or marked it Ok, it comes back to review. The list and the block say why: **Changed after your comment** or **Changed after Ok**. You see only what is new since then, compared with the code as it was when you sent the comment or pressed Ok, not since the last message. **Show whole change** switches to everything that changed since the starting point of the review.

Sometimes Racoon cannot be sure what is new, and then it shows the whole change:

- the block was joined with another one or split
- a block of a new file got another name, or never had one
- you made a commit in between, or chose another starting point
- it is a notebook cell, an image or another file that is not text
- the block was very long, or you marked thousands of lines Ok after it

`Alt+K` goes to each block that changed after a comment once, and then on to the rest, in order. `Alt+J` goes back through the file as usual.

On such a block there is no **Ask again** and no **Done**, because the usual actions do the same:

- **Ok** closes the request. `Alt+U` takes the Ok back and opens the request again.
- **Comment on block** goes on with it. The message says "I asked before", with your earlier requests about this code, and then your new comment. On the block, the older ones are under **earlier requests**, below the last one.

A request about some lines follows only those. When the block changed somewhere else, it says **the block changed, but not here**, and keeps **Ask again** and **Done**.

A request about a whole file closes with **Done**, or with your next message.

The line above the list, for example "4 of 6 open requests changed", counts requests you have not closed. It does not say that they were met. If the agent solved a request somewhere else, choose **Done** on it. In the editor you see the same labels, but always the whole change.

The **Last message** tab in Review and Send shows the whole text you sent, and **Copy again** puts it back on the clipboard. Next to it are the open requests, and the tab shows how many there are. **Ask again** puts one in the next message, and **Done** closes it.

### Comments without a block

The code you commented on can leave the review: it was committed, you chose another starting point, or the change was taken out. Your comment then gets a row of its own under the file, which tells what became of the code:

| The row says | Meaning |
| --- | --- |
| still in the file, line 42 | The code is as it was, only not among the changes you are reviewing |
| changed since, now at line 42 | It was rewritten, and the new version is not in the review either |
| not changed | A comment on lines, which are as they were |
| no longer in the file | It was rewritten or removed, and Racoon cannot tell where |

Click the row to see your comment and the code you wrote it about. **Go to code** opens the file at that line, when there is one. Choose **Done** if a request is settled, or **Ask again** if it is not. Racoon does not decide this for you: that the code changed does not mean it changed the way you asked.

An open request stays until you choose, even after you send other messages. `Alt+U` takes back **Done**. If the block comes back to the review, the comment goes back under it.

## Filtering by kind of file

When a change mixes code with documentation, data and images, you can look at one kind at a time. Choose the filter button on the **Changes** row, then tick one or more categories. The list follows every tick, and with nothing ticked you see all files.

While a filter is on:

- The first row of the list names the categories and says how many blocks are hidden. Its `×` shows all files again.
- Moving to the next block or file stays inside the filter. When nothing is left there, Racoon says how much is still hidden.
- **Undo All Ok** touches only the files you see.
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
