# Troubleshooting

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

Still stuck? [Open an issue](https://github.com/cataliiin/racoon/issues).
