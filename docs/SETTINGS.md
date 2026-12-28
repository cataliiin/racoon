# Settings and data

## Settings

Choose **Settings** from the `…` menu of the list.

| Setting | What it does | Default |
| --- | --- | --- |
| `racoon.openInEditor` | Opens files from the panel over it (`fullWidth`) or next to it (`beside`) | `fullWidth` |
| `racoon.blocksInEditors` | Shows blocks only in files opened from Racoon (`fromRacoon`) or in every changed file (`always`) | `fromRacoon` |
| `racoon.blocksInList` | Shows the blocks of each file in the list. When off, the list has [only files](GUIDE.md#only-files) | `true` |
| `racoon.navigateOkBlocks` | Previous and next also stop at Ok blocks and files | `false` |
| `racoon.contextLines` | Unchanged lines shown around a change in the panel, from 0 to 50. Affects only what you see; short functions are always shown whole, and the lines never go past the function or class of the change | `3` |
| `racoon.codeView` | How the panel shows code: `changes`, `sideBySide` or `new` | `changes` |
| `racoon.previewMarkdown` | Shows Markdown files as formatted text and CSV files as tables in the panel | `true` |
| `racoon.showRaccoon` | Shows the raccoon and its animations. When off, you always see the list at once | `true` |
| `racoon.shortcuts.showHints` | Shows shortcuts on buttons and in tooltips | `true` |
| `racoon.shortcuts.enabled` | Turns all Racoon shortcuts on or off | `true` |

## Your data

Your decisions, drafts and ignore rules are kept in VS Code's storage for the workspace, on your computer. [Categories](GUIDE.md#filtering-by-kind-of-file) are in its storage for all workspaces. Nothing is added to the project, so nothing shows in `git status`, and your Git index is never touched.

Code reaches the agent only when you paste the message.
