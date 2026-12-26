import * as vscode from 'vscode';

/** Turns a setting on or off. Where it is already changed for this project, it is changed there. */
export async function turn(name: 'showRaccoon' | 'blocksInList', on: boolean): Promise<void> {
  const settings = vscode.workspace.getConfiguration('racoon');
  const { Global, Workspace } = vscode.ConfigurationTarget;
  await settings.update(name, on, settings.inspect(name)?.workspaceValue === undefined ? Global : Workspace);
}
