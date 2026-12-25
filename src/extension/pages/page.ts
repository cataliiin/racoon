import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

type Script = 'webview' | 'recap' | 'categories' | 'raccoon';

/** A tab that runs one of our scripts and nothing else. */
export function createPage(
  extensionUri: vscode.Uri,
  viewType: string,
  title: string,
  script: Script,
): vscode.WebviewPanel {
  const panel = vscode.window.createWebviewPanel(viewType, title, vscode.ViewColumn.Active, {
    retainContextWhenHidden: true,
  });
  panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'racoon-tab.svg');
  fillPage(panel.webview, extensionUri, title, script);
  return panel;
}

export function fillPage(webview: vscode.Webview, extensionUri: vscode.Uri, title: string, script: Script): void {
  const dist = vscode.Uri.joinPath(extensionUri, 'dist');
  webview.options = { enableScripts: true, localResourceRoots: [dist] };
  const nonce = randomBytes(16).toString('base64');
  const source = webview.asWebviewUri(vscode.Uri.joinPath(dist, `${script}.js`));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.css'));
  webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';${script === 'webview' ? ' img-src data:; media-src data: blob:;' : ''}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style.toString()}">
<title>${title}</title>
</head>
<body><div id="app"></div><script nonce="${nonce}" src="${source.toString()}"></script></body>
</html>`;
}
