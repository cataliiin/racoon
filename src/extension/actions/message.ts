import * as vscode from 'vscode';
import type { App } from '../app.ts';

/** What is sent to the agent. */
export function messageActions(app: App) {
  async function send(): Promise<void> {
    if (!app.current) return;
    const deliver = (message: string) => vscode.env.clipboard.writeText(message);
    let result = await app.current.send(deliver);
    if (result.kind === 'ignored') {
      const count = result.threads.length;
      const resend = { title: 'Ask Again' };
      const drop = { title: 'Drop' };
      const answer = await vscode.window.showWarningMessage(
        count === 1
          ? 'You asked for a change before, but the code is still the same. Ask again?'
          : `You asked for ${count} changes before, but the code is still the same. Ask again?`,
        {
          modal: true,
          detail: result.threads
            .map((thread) => `• ${thread.track.label ?? thread.track.path}: ${thread.comment.trim() || 'proposed code'}`)
            .join('\n'),
        },
        resend,
        drop,
      );
      if (!answer) return;
      result = await app.current.send(deliver, answer === resend ? 'resend' : 'drop');
    }
    if (result.kind === 'nothing') {
      void vscode.window.showInformationMessage('Nothing to send. Write a comment or propose code first.');
    } else if (result.kind === 'sent') {
      // The page itself says what happened.
      if (app.recap.active) return;
      const { count } = result;
      const show = 'Show Message';
      void vscode.window
        .showInformationMessage(
          `${count === 0 ? 'Your note is' : count === 1 ? '1 comment' : `${count} app.comments`} copied. Paste the message into the agent’s chat.`,
          show,
        )
        .then((answer) => (answer === show ? app.recap.open() : undefined));
    }
  }

  async function recap(): Promise<void> {
    app.recap.open();
    // What the agent changed a moment ago has to be in the message.
    await app.current?.refresh();
  }

  async function copy(): Promise<void> {
    if (!app.current) return;
    await app.current.refresh();
    if (app.current.error) throw new Error(app.current.error);
    await vscode.env.clipboard.writeText(app.current.preview());
    void vscode.window.setStatusBarMessage('$(check) Message copied. Your drafts are still here.', 4000);
  }

  async function copyLast(): Promise<void> {
    if (!app.current?.lastSent) return;
    await vscode.env.clipboard.writeText(app.current.lastSent.text);
    void vscode.window.setStatusBarMessage('$(check) The last message was copied again.', 4000);
  }

  async function openText(): Promise<void> {
    if (!app.current) return;
    const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: app.current.preview() });
    await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
  }

  async function discardAll(): Promise<void> {
    const session = app.current;
    const count = session?.drafts.length ?? 0;
    if (!session || count === 0) return;
    const drafts = (number: number) => (number === 1 ? '1 draft' : `${number} drafts`);
    const held = session.drafts.filter((thread) => thread.held).length;
    const confirm = 'Delete All';
    const answer = await vscode.window.showWarningMessage(
      `Delete ${drafts(count)}?`,
      {
        modal: true,
        detail: `All comments and proposed code that were not sent yet go away${held > 0 ? `, including ${held} saved for later` : ''}. Your files, the general instructions and what was already sent stay as they are.`,
      },
      confirm,
    );
    if (answer !== confirm) return;
    const deleted = session.discardAll();
    if ((await vscode.window.showInformationMessage(`${drafts(deleted.length)} deleted.`, 'Undo')) !== 'Undo') return;
    const missing = deleted.filter((thread) => !session.restoreDraft(thread)).length;
    if (missing > 0) {
      void vscode.window.showWarningMessage(`${drafts(missing)} could not come back: there is a newer one in the same place.`);
    }
  }

  return {
    send, recap, copy, copyLast, openText, discardAll,
  };
}

export type MessageActions = ReturnType<typeof messageActions>;
