# Racoon

**Review what your AI agent changed, block by block, and send it one precise message.**

![Reviewing two blocks: one is Ok, one gets a comment, and only the new code comes back](docs/images/demo.gif)

Coding agents change a lot at once, and every fix means reading the diff again. Racoon remembers what you have read and brings back only what is new.

1. **Read** each changed block. Press `Alt+A` if it is fine, or `Alt+C` to comment.
2. **Send** all your comments to the agent as one message.
3. **Repeat** with only what the agent changed since.

Works with **Claude Code, Codex, Copilot** or any other agent you can paste a message to.

## Features

### Whole functions, not scattered lines

See which functions changed before you open a file, then read the whole function with its changes marked. In very long ones, you see just the parts that changed. Accept one and comment on the next.

![The Racoon panel: one block to review, and one with proposed code](docs/images/panel.png)

This is not guesswork: Racoon comes with real parsers, built with [tree-sitter](https://tree-sitter.github.io), for **JavaScript, TypeScript, Python, Go, Java, C, C++, C#, Rust, PHP and Ruby**. They run on your computer. In other languages, you see the changed lines with a few around them.

### See Markdown and images, not just their source

**Compare Markdown as formatted text,** with headings, tables and lists. See the changes in one column or side by side, and switch to the source with `Alt+I`.

![Two versions of a Markdown file side by side, formatted, with the changed words and table cells marked](docs/images/markdown.png)

**See images as images,** the old version next to the new one. The **Changes** view also marks the parts that differ.

![The old and the new version of an image, side by side](docs/images/image.png)

Racoon also shows CSV files as tables, Jupyter notebooks with their output, and what changed in sound, video, fonts and ZIP archives. [All kinds of files](docs/GUIDE.md#kinds-of-files)

### Review only the files you care about

Agents mix code with docs, configuration and images. Filter the list to look at one kind at a time:

- **Ready-made filters:** **Code**, **Docs**, **Data & Config** and **Media**. Combine them as you like.
- **Your own categories:** for example only `*.proto` or `/api/`, with patterns as in `.gitignore`.
- **Ignore rules:** leave out for good the files and folders you never want to review.

Your progress still counts everything, so a filter never makes you miss a change. [More about filters](docs/GUIDE.md#filtering-by-kind-of-file)

### One message the agent can follow

Comment on a line, a block or a whole file. Racoon puts everything in one message, with the file, function, lines and code of each comment, and tells the agent what to leave alone.

![Review and Send: the message, with what goes into it on the right](docs/images/review-and-send.png)

### Fix it yourself when that is faster

Write the version you want, then send it to the agent or save it straight to the file. You can also revert a change with one key. All of this works in the editor too, with IntelliSense.

![Reviewing in the editor: one block is Ok, the other gets new code written with IntelliSense and proposed to the agent](docs/images/editor.gif)

### Never read the same thing twice

A block you marked Ok stays Ok until its code or its place changes. When the agent edits something you already reviewed, you see just the latest edits, next to what you asked for.

### Keep your hands on the keyboard

You can do a whole review without touching the mouse. The same shortcuts work in the Racoon panel and in the editor, and the buttons show them, so you learn them as you go.

| Shortcut | What it does |
| --- | --- |
| `Alt+J` / `Alt+K` | Previous / next block |
| `Alt+A` | Ok, and go to the next block |
| `Alt+C` | Comment |
| `Alt+P` | Propose your own code |
| `Alt+X` | Revert the change |
| `Alt+U` | Undo |
| `Alt+M` | Review and send the message |

On macOS, use `Ctrl+Option` in place of `Alt`. You can change any of them. [All shortcuts](docs/SHORTCUTS.md)

### And more

- **Review from any point:** uncommitted changes, everything not pushed yet, or everything since a commit.
- **Four views:** changes in one column, side by side, only the new version or only the old one.
- **Ok in bulk:** accept a whole file or folder when you trust it.

## Private by design

No server, no account, no API key, no telemetry. Racoon has no AI of its own and adds nothing to your project. Your code reaches the agent only when you paste the message.

## Get started

Install Racoon, open a project with a Git repository and click the raccoon in the Activity Bar. Your uncommitted changes are already there.

You need VS Code 1.100 or newer and Git. This is a preview, tested mostly on Windows.

**Learn more:** [Getting started](docs/GETTING_STARTED.md) · [User guide](docs/GUIDE.md) · [Shortcuts](docs/SHORTCUTS.md) · [Settings](docs/SETTINGS.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Changelog](CHANGELOG.md) · [Development](docs/DEVELOPMENT.md)

Found a problem, or missing something? [Open an issue](https://github.com/cataliiin/racoon/issues).

Free software, under the [GNU General Public License v3](LICENSE). Copyright (C) 2026 cataliiin. The licenses of the libraries it includes come with the extension, in `dist/licenses.txt`.
