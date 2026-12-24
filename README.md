# Racoon

**Review changed code block by block in VS Code, then send your AI agent one precise message.**

Coding agents change a lot at once. Racoon splits those changes into small blocks, remembers which ones you have read, and turns your remarks into a single message to paste into the agent's chat. When the agent changes the code again, only what is different comes back for review.

You do the reviewing: Racoon has no AI of its own. It works with any agent, and just as well for changes you made yourself.

![The Racoon panel: one block to review, and one with proposed code](docs/images/panel.png)

## Why use it

- **Nothing slips through.** Every change is in the list, including new files, renames, binaries and permissions.
- **You never read the same thing twice.** Ok holds for as long as the block stays exactly the same.
- **The agent knows exactly what you mean.** Each remark carries its file, function, lines and code.
- **You can fix things yourself.** Propose code to the agent, write it straight to the file, or put the old code back.
- **It stays on your machine.** No server, no API key, no telemetry. Code reaches the agent only when you paste the message.

## Install

You need VS Code 1.100 or newer, Git, and a project with a Git repository. Racoon is not on the Marketplace yet, so build it from this folder with a recent Node.js (24 is what it is developed with):

```powershell
npm install
```

```powershell
npm run package
```

```powershell
code --install-extension racoon-0.0.1.vsix --force
```

Then run **Developer: Reload Window** from the Command Palette.

## Your first review

1. **Let the agent work.** Changed blocks show up on their own under the Racoon icon in the Activity Bar.
2. **Open a block** and read it.
3. **Decide**, with a button or a key:

   | Decision | Shortcut | What happens |
   | --- | --- | --- |
   | Ok | `Alt+A` | The block is done, and you move on to the next one |
   | Comment | `Alt+C` | You tell the agent what to change |
   | Propose code | `Alt+P` | You write your own version of the block |
   | Revert change | `Alt+X` | The old code goes back into the file |

4. **Press `Alt+M`** to open Review and Send. Check the message, choose **Copy and mark as sent**, and paste it into the agent's chat.
5. **Review the next round.** Blocks the agent changed come back, with what you asked for shown above the new code.

Changed your mind? `Alt+U` undoes a decision. Comments save themselves as you type.

> On macOS, use `Ctrl+Option` in place of `Alt`. [All shortcuts](docs/GUIDE.md#shortcuts) can be changed or turned off.

Has the agent already committed? Choose **Review From…** above the list and pick the first commit to review.

## What the agent receives

![Review and Send: the message on the right, its options on the left](docs/images/review-and-send.png)

The message is plain Markdown. This is one comment, followed by what is already settled:

````markdown
## 1. `src/validate.ts` · validateOrder() · lines 3-5

**Current code:**
```ts
export function validateOrder(order: Order): boolean {
  return order.items.every((item) => item.quantity > 0);
}
```

**Comment:** Also reject an order without items.

## Do not modify, already verified

- `src/api/routes.ts` (all changes)
- `src/order.ts`: calcTotal()

---

Reply briefly to each comment, by its number.
````

## Learn more

- **[User guide](docs/GUIDE.md):** every feature, all shortcuts and settings, and answers to common problems.
- **[Development](docs/DEVELOPMENT.md):** building, testing, architecture and the reasons behind the design.
