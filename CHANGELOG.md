# Changelog

## 0.1.1

- Racoon starts with VS Code: its icon shows how much there is to review before you open it, and the first time a message takes you to the first change.
- In a folder that is not trusted, the icon stays in place and the list says what to do. Before, Racoon was missing without a word.
- When Git refuses a folder that belongs to another user, the list explains it and copies the command that allows it.
- The **Old** view is only for reading. Ok, comments and proposals are about the current code, which it does not show. It is also no longer remembered, nor a value of `racoon.codeView`.
- A block that is scrolled out of sight is no longer the active one, so shortcuts never act on something you cannot see. Click a block or press `Alt+K` to choose one.
- A button after the last block of a file opens the next file to review.
- In the message, a folder where every change is Ok is named once under “Do not modify”, instead of each of its files.
- **Ok All Generated Files** is gone from the menu.
- `Alt+U` always takes back your last decision, and the status bar says which one. Before, it could be about the current block instead.
- The license is now GPL v3.

## 0.1.0

First public version, as a preview.

- Every change since the last commit, or since a commit you choose, split into blocks to read one by one.
- **Ok** holds for as long as a block stays the same. When it changes, you see only what is new since you decided.
- Comments and proposed code go to the agent in a single message, to paste into its chat.
- Review in the Racoon panel or in the editor, with the same shortcuts.
- Images, sound, video, fonts, archives, Markdown, tables and notebooks are shown as what they are.
- Files can be ignored, or filtered by category.
- Everything stays on your computer: no server, no API key, no telemetry.
