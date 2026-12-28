# Changelog

## 0.1.3

**New**

- C and C++ have real parsers too. A change inside a function of up to 64 lines is one block with the whole function, names are right more often, and the lines around a change stop where its function does. Tests written with macros, such as `TEST(Cart, Adds)`, are named by the whole call.
- The list can show only files, without their blocks: turn off `racoon.blocksInList`. A click on a file opens its first block that is not Ok, and its row says what is left. The setting is on at first, so the blocks are still listed.

**Changed**

- Blocks in C and C++ files that start or end somewhere else now have to be marked Ok again, once. Requests you already sent about short functions there may say **Changed after your comment** once, even if the agent changed nothing.
- In a new or rewritten file, there is some space above each block for its buttons, so they no longer cover the code. While you scroll through a long block, its name stays in sight too. The line numbers of the chosen block light up, so it is easier to see which one it is.
- In a new or rewritten file, a click on a line or on its number chooses the block and no longer colors the line. Only the lines you comment on with the **+** are colored.
- In the editor, the lines of a new or rewritten file are no longer highlighted, since that was almost all of them. Only the colored line on the left stays.
- In new C, C++ and C# files, an `#if` is in the same block as the function after it, and an `#endif` as the one before it.

## 0.1.2

**New**

- A change inside a function of up to 64 lines is one block with the whole function, so you read it in its context and only once. In longer functions, and everywhere else, a block is still the changed lines with a few around them. This works in JavaScript, TypeScript, Python, Go, Java, C#, Rust, PHP and Ruby.
- A raccoon shows the work when you refresh, choose where the review starts or open the list for the first time: what it compares, which files and functions it goes through and what it found. When nothing is left to review, it sleeps in the place of the list. Click it to skip, or choose **Hide the Raccoon** from the `…` menu.
- Comment on one line or on several, not only on a block or a file: press the **+** next to a line, or drag it over more lines. Every block can have as many of these as you like, each shown right under its lines. The agent gets exactly those lines, with a few around them, and the message says **whole block** where that is meant.
- In the editor, the **+** also works on lines that did not change, anywhere in a changed file. `Alt+C` is about the selected lines.
- Each comment on lines follows its own lines when the code changes, so you can see which of your requests were handled.

**Changed**

- In a new or rewritten file, pointing at a block only makes the bar on its side wider. Its actions show faded in the corner, without moving the code, and a click chooses a line.
- Functions are recognized by real parsers in JavaScript, TypeScript, Python, Go, Java, C#, Rust, PHP and Ruby, so names are right more often and new files are split where functions really start and end. Blocks that start or end somewhere else now have to be marked Ok again, once.
- A block is about one function. New, deleted and changed functions next to each other each have their own, where Git shows them as one change. Only those that cannot be told apart, such as renamed ones, still share a block, which names them all. Blocks taken apart by this have to be marked Ok again, once.
- After the update, requests you already sent about short functions may say **Changed after your comment** once, even if the agent changed nothing: their block now holds the whole function. Your comments, drafts and requests are all kept.
- The lines around a change stop at the start and end of its function, class or type, so a block no longer shows the end of the function above under the name of another. The comment right above a function comes along whole.
- The parts of a new or rewritten file are called blocks too, not sections. One Ok still covers the whole file.
- Every comment says what it is about, **Whole block** with its name or **Whole file**, and the button is now **Comment on block**.
- Changes share a block only with at most four unchanged lines between them, not six, and only in the same function. Blocks taken apart by this have to be marked Ok again, once.
- The line numbers of a block are those of its changes, without the unchanged lines around them: `line 4`, not `lines 1-7`. The message for the agent has the same numbers, and deleted code says which line it comes after.
- In the editor, only the changed lines are highlighted. The colored line on the left goes along the whole block, with the actions right above it, so changes with other lines between them are seen to belong together.
- Blocks that are only parts of a long function say so: which change it is out of how many, and how long the function is.
- In the editor, a comment on a whole block is right under the block and no longer colors its lines: only the line on the left changes its color.
- In the editor, an empty comment box says that the comment is for the agent.
- **Review From…** is easier to read: each commit shows only its own details, the title says what the highlighted row would review, and what you review now is always checked, even when it starts at an old commit or on another branch.

**Fixed**

- On Windows, a `git.exe` in the project no longer runs instead of Git.
- New files with hundreds of blocks no longer slow down the list and the writing of comments.
- With `racoon.contextLines` above 3, the panel no longer starts Git after every letter of a comment.
- A comment opened right after its file no longer fails to show up in the editor sometimes.
- When Git fails right after your code was written to the file, Racoon says so, instead of saying that the block has other changes.
- Code you wrote right next to where code was deleted goes to the file in the order you wrote it, and **Undo Edit** puts back the lines around a deleted block in their place.
- A deleted function has its own name on the block, not that of the function below it or of its class.
- Functions written as `name = function () {…}`, in parentheses, with `as Type` after them, as fields of a JavaScript class or under a key that is a sentence are recognized too.

## 0.1.1

**New**

- Racoon starts with VS Code, and its icon shows how many blocks are left to review.
- When Racoon cannot start in a folder, the list says why and what to do.
- A button after the last block of a file opens the next file to review.

**Changed**

- The message is clearer and usually shorter. It shows changes as diffs, puts your comment first, shortens long code and asks the agent to answer questions without changing code.
- Shortcuts act only on a block you can see. Click a block or press `Alt+K` to choose one.
- `Alt+U` always takes back your last decision, and the status bar says which one.
- The **Old** view is only for reading, and `racoon.codeView` no longer accepts it.
- The message names a folder once when everything in it is Ok, instead of listing each file.
- The license is now GPL v3.

**Removed**

- **Ok All Generated Files**. Use the double check mark on a file or folder instead.

## 0.1.0

First public version, as a preview.

- Review every change block by block, in the Racoon panel or in the editor.
- **Ok** holds until the block changes. Then you see only what is new.
- Send your comments and proposed code to the agent as one message.
- See images, Markdown, tables, notebooks and other files as what they are.
- Ignore files, or filter them by category.
- Everything stays on your computer.
