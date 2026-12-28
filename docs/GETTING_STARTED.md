# Getting started

From installing Racoon to finishing your first review. For every detail of a feature, see the [user guide](GUIDE.md).

**Contents:** [Install](#install) · [1. Open the changes](#1-open-the-changes) · [2. Decide on each block](#2-decide-on-each-block) · [3. Send the message](#3-send-the-message) · [4. Review the next round](#4-review-the-next-round) · [Panel or editor](#panel-or-editor) · [Good to know](#good-to-know)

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

## 1. Open the changes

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

## 2. Decide on each block

![The Racoon panel: one block to review, and one with proposed code](images/panel.png)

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

## 3. Send the message

Press `Alt+M` to open **Review and Send**. Read the message, change what you like, then choose **Copy and mark as sent** (`Ctrl+Enter`) and paste it into the agent's chat.

![Review and Send: the message, with what goes into it on the right](images/review-and-send.png)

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

## 4. Review the next round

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

## Panel or editor

You can review in two places, with the same drafts and shortcuts:

- **In the Racoon panel,** all changed blocks of a file are one below the other. Best for reading quickly. The selector at the top, or `Alt+L`, shows the code as **Changes**, **Side by side**, **New** or **Old**; the last one is only for reading. Images, Markdown, notebooks and [other kinds of files](GUIDE.md#kinds-of-files) are shown as what they are.
- **In the editor,** you see the whole file, with the actions above each block. Best when you need the surrounding code or IntelliSense.

![Reviewing in the editor: one block is Ok, the other gets new code written with IntelliSense and proposed to the agent](images/editor.gif)

Switch between them with **Review in the Editor** and **Review in the Racoon Panel** on the **Changes** row.

## Good to know

- **Your files change only when you ask:** with **Write to file**, **Revert change**, **Delete file**, or by undoing one of these.
- **When in doubt, a block comes back.** Ok holds only for the same text in the same place.
- **An Ok block is finished.** To comment on it, choose **Undo** first.
- **Comments are never lost.** If the code leaves the review, the comment stays in the list until you close it.
- **Files you open yourself have no blocks in them.** Press `Alt+B` to show blocks in every changed file.

## Where to go next

[Shortcuts](SHORTCUTS.md) · [Settings](SETTINGS.md) · [Troubleshooting](TROUBLESHOOTING.md) · [User guide](GUIDE.md)
