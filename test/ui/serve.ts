/**
 * The review page in a normal browser, on top of a real session and a sample
 * project. For looking at the interface: npm run ui
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { effectiveKeys, keyLabel } from '../../src/core/util/keybindings.ts';
import { SHORTCUTS } from '../../src/shared/shortcuts.ts';
import { findRepository } from '../../src/git/history.ts';
import { useParsers } from '../../src/parsers/parsers.ts';
import { ReviewSession } from '../../src/session/session.ts';
import { emptyState, Store } from '../../src/session/store.ts';
import { colorsOf, linesAround } from '../../src/session/view/around.ts';
import { fileNextTo } from '../../src/session/view/files.ts';
import { Highlighter } from '../../src/session/view/highlighter.ts';
import { mediaOf } from '../../src/session/view/media.ts';
import { panelState } from '../../src/session/view/panelState.ts';
import type { CodeView } from '../../src/shared/codeView.ts';
import type { ToExtension, ToPanel } from '../../src/shared/protocol.ts';

const PORT = 4173;
const temp = mkdtempSync(path.join(tmpdir(), 'racoon-ui-'));
const root = path.join(temp, 'magazin');
const dist = path.resolve(import.meta.dirname, '../../dist');
useParsers(path.join(dist, 'parsers'));
process.on('exit', () => rmSync(temp, { recursive: true, force: true }));
process.on('SIGINT', () => process.exit());

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
function write(name: string, content: string): void {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), content);
}

const ORDER = `import { db } from './db';
import type { Item, Order } from './types';

const VAT = 0.19;

/** Adds up the items, without tax. */
export function calcTotal(items: Item[]): number {
  let total = 0;
  for (const item of items) {
    total += item.price;
  }
  return total;
}

export function formatPrice(value: number): string {
  return value.toFixed(2) + ' EUR';
}

export async function saveOrder(order: Order): Promise<void> {
  if (!order.items.length) {
    throw new Error('empty');
  }
  const total = calcTotal(order.items);
  await db.insert('orders', { ...order, total });
}

export async function cancelOrder(id: string): Promise<void> {
  await db.remove('orders', id);
}
`;
const EDITED = ORDER.replace('total += item.price;', 'total += item.price * item.quantity;')
  .replace("throw new Error('empty');", "throw new Error(`Order ${order.id} has no items`);")
  .replace('const total = calcTotal(order.items);', 'const net = calcTotal(order.items);\n  const total = net * (1 + VAT);\n  // TODO: validate the address <script>alert("x")</script>')
  .replace("await db.remove('orders', id);", "await db.update('orders', id, { status: 'cancelled' }); // \u202e\u2066 hidden");
const VALIDATE = `import type { Order } from './types';

export function validateOrder(order: Order): string[] {
  const errors: string[] = [];
  if (order.items.length === 0) errors.push('The order has no items');
  if (!order.address) errors.push('The address is missing');
  return errors;
}

export class AddressBook {
  readonly #known = new Map<string, string>();

  add(id: string, address: string): void {
    this.#known.set(id, address);
  }
}
`;

mkdirSync(root);
git('init', '-q');
git('config', 'user.name', 'Demo');
git('config', 'user.email', 'demo@example.com');
write('src/orders/order.ts', ORDER);
write('package-lock.json', '{\n  "version": 1\n}\n');
const LONG = Array.from({ length: 3000 }, (_, i) => `export const value${i} = ${i};`);
write('src/long.ts', `${LONG.join('\n')}\n`);
git('add', '-A');
git('commit', '-qm', 'start');
write('src/orders/order.ts', EDITED);
write('src/long.ts', `${LONG.map((l, i) => (i % 1000 === 500 ? `${l} // changed` : l)).join('\n')}\n`);
write('src/orders/validate.ts', VALIDATE);
write('package-lock.json', '{\n  "version": 2\n}\n');

const repository = (await findRepository(root))!;
const session = new ReviewSession(repository, emptyState(), new Store(path.join(temp, 'review.json')));
const highlighter = new Highlighter();
await session.refresh();
let shown: string | null = null;
let view: CodeView = 'changes';
let preview = true;

async function receive(message: ToExtension | { type: 'agent' }): Promise<ToPanel[]> {
  let focus: string | undefined;
  const go = (blockId: string | undefined) => {
    const block = blockId === undefined ? undefined : session.findBlock(blockId);
    if (block) [shown, focus] = [block.path, block.id];
  };
  switch (message.type) {
    case 'agent': {
      const file = path.join(root, 'src/orders/order.ts');
      writeFileSync(file, readFileSync(file, 'utf8').replace('  const net', '  assertValid(order);\n  const net'));
      await session.refresh();
      break;
    }
    case 'media': return [{ ...message, ...(await mediaOf(session, message.path)) }];
    case 'view': ({ view } = message); break;
    case 'preview': preview = message.on; break;
    case 'approve':
      session.approve(message.blockId);
      go(session.nextToReview(message.blockId)?.id);
      break;
    case 'withdraw':
      if (session.reverted().some(({ id }) => id === message.blockId)) console.log(await session.undoRevert(message.blockId));
      else session.withdrawApproval(message.blockId);
      break;
    case 'draft': session.saveComment(message.blockId, message.comment, message.threadId ?? undefined); break;
    case 'lineDraft': session.saveLineDraft(message.blockId, message.lines, message.comment, message.threadId); break;
    case 'comment': session.editDraft(message.threadId, message.comment); break;
    case 'propose': {
      console.log('opens the editor');
      break;
    }
    case 'code': session.saveCode(message.blockId, message.code, message.threadId ?? undefined, message.outside, message.version); break;
    case 'writeCode': {
      session.saveCode(message.blockId, message.code, message.threadId ?? undefined, message.outside, message.version);
      const target = session.findBlock(message.blockId);
      const draft = target && session.threadsOf(target).find((thread) => thread.code !== undefined);
      if (draft) console.log('apply:', await session.apply(draft.id));
      break;
    }
    case 'colors': {
      const target = session.findBlock(message.blockId);
      return target ? [{ ...message, lines: await colorsOf(session, target, message.code, message.above, message.below) }] : [];
    }
    case 'around': {
      const { type, blockId, above, below } = message;
      const target = session.findBlock(blockId);
      return [{ type, blockId, around: target ? await linesAround(session, target, above, below) : null }];
    }
    case 'revert': console.log('revert:', await session.revert(message.blockId)); break;
    case 'fileDraft': session.saveFileDraft(message.path, message.comment, message.threadId ?? undefined); break;
    case 'discard': session.discard(message.threadId); break;
    case 'acknowledge': session.acknowledge(message.threadId); break;
    case 'resend': session.resend(message.threadId); break;
    case 'apply': console.log('apply:', await session.apply(message.threadId)); break;
    case 'clearFilter': session.setFilter([]); break;
    case 'recap': console.log(session.preview()); break;
    case 'nextAnswer': {
      const next = session.nextAnswer(focus);
      if (next) {
        session.visit(next.id);
        shown = next.path;
        go(next.id);
      }
      break;
    }
    case 'nextFile':
    case 'previousFile': {
      const next = fileNextTo(session, shown, message.type === 'nextFile' ? 1 : -1, false);
      if (next) shown = next.path;
      go(next?.blockId);
      break;
    }
  }
  const state = await panelState(session, highlighter, shown, undefined, false, view, preview);
  shown = state.file?.path ?? null;
  return [...(message.type === 'ready' ? [{ type: 'hints' as const, hints: HINTS }] : []), { type: 'state', state }, ...(focus ? [{ type: 'focus' as const, blockId: focus }] : [])];
}

const THEMES = {
  dark: `--vscode-editor-background:#1f1f1f;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;--vscode-panel-border:#2b2b2b;--vscode-sideBarSectionHeader-background:#181818;--vscode-button-background:#0078d4;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#026ec1;--vscode-button-secondaryBackground:#313131;--vscode-button-secondaryForeground:#ccc;--vscode-button-secondaryHoverBackground:#3c3c3c;--vscode-textLink-foreground:#4daafc;--vscode-focusBorder:#0078d4;--vscode-input-background:#313131;--vscode-input-foreground:#ccc;--vscode-input-border:#3c3c3c;--vscode-input-placeholderForeground:#989898;--vscode-diffEditor-insertedLineBackground:#9bb95533;--vscode-diffEditor-removedLineBackground:#ff000033;--vscode-diffEditor-insertedTextBackground:#9ccc2c33;--vscode-diffEditor-removedTextBackground:#ff000033;--vscode-editorLineNumber-foreground:#6e7681;--vscode-textCodeBlock-background:#2b2b2b;--vscode-charts-yellow:#cca700;--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-charts-purple:#b180d7;--vscode-gitDecoration-addedResourceForeground:#81b88b;--vscode-gitDecoration-deletedResourceForeground:#c74e39;`,
  light: `--vscode-editor-background:#fff;--vscode-foreground:#3b3b3b;--vscode-descriptionForeground:#6b6b6b;--vscode-panel-border:#e5e5e5;--vscode-sideBarSectionHeader-background:#f8f8f8;--vscode-button-background:#005fb8;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#0258a8;--vscode-button-secondaryBackground:#e5e5e5;--vscode-button-secondaryForeground:#3b3b3b;--vscode-button-secondaryHoverBackground:#ccc;--vscode-textLink-foreground:#005fb8;--vscode-focusBorder:#005fb8;--vscode-input-background:#fff;--vscode-input-foreground:#3b3b3b;--vscode-input-border:#cecece;--vscode-input-placeholderForeground:#767676;--vscode-diffEditor-insertedLineBackground:#9bb95533;--vscode-diffEditor-removedLineBackground:#ff000033;--vscode-diffEditor-insertedTextBackground:#9ccc2c40;--vscode-diffEditor-removedTextBackground:#ff000033;--vscode-editorLineNumber-foreground:#6e7681;--vscode-textCodeBlock-background:#f8f8f8;--vscode-charts-yellow:#bf8803;--vscode-charts-blue:#1a85ff;--vscode-charts-green:#388a34;--vscode-charts-purple:#652d90;--vscode-gitDecoration-addedResourceForeground:#587c0c;--vscode-gitDecoration-deletedResourceForeground:#ad0707;`,
};

const { contributes } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'));
const keys = effectiveKeys(contributes.keybindings, [], false);
const HINTS = Object.fromEntries(Object.entries(SHORTCUTS)
  .filter(([action, command]) => action !== 'send' && keys.has(command))
  .map(([action, command]) => [action, keyLabel(keys.get(command)!, false)]));

const SHIM = `
const post = async (message) => {
  const response = await fetch('/message', { method: 'POST', body: JSON.stringify(message) });
  for (const reply of await response.json()) window.postMessage(reply, '*');
};
let queue = Promise.resolve();
// VS Code matches the keys; here the defaults are enough.
const hints = ${JSON.stringify(HINTS)};
document.addEventListener('keydown', (event) => {
  const key = [event.ctrlKey && 'Ctrl', event.shiftKey && 'Shift', event.altKey && 'Alt', event.key.length === 1 ? event.key.toUpperCase() : event.key].filter(Boolean).join('+');
  const action = Object.keys(hints).find((name) => hints[name] === key);
  if (!action) return;
  event.preventDefault();
  window.postMessage({ type: 'key', action }, '*');
});
window.agent = () => post({ type: 'agent' });
window.acquireVsCodeApi = () => ({ postMessage: (message) => { queue = queue.then(() => post(message)); } });
`;

const RACCOON_SHIM = `
const send = (message, after = 0) => setTimeout(() => window.postMessage(message, '*'), after);
const rest = { text: 'Nothing to review. The raccoon can nap.', detail: 'New changes show up here on their own. Already committed? Choose where the review starts from.', action: 'Review Recent Commits' };
window.nap = (news = null) => send({ type: 'rest', rest, news });
const step = (kind, text, details, done, after) => send({ type: 'step', step: { kind, text, details, done } }, after);
window.play = (pace = 'full') => {
  send({ type: 'start', pace });
  step('compare', 'Rummaging through your diff…', ['Comparing with commit a1b2c3d'], 'Compared with commit a1b2c3d', 5);
  step('files', 'Sniffing 24 files…', Array.from({ length: 24 }, (_, i) => 'src/orders/part' + i + '.ts'), 'Read 24 files', 150);
  step('blocks', 'Digging out what changed…', Array.from({ length: 40 }, (_, i) => 'function' + i + '()'), 'Found what changed in each', 160);
  step('approvals', 'Washing what you already checked…', ['Comparing them with the code as it is now'], 'Checked your Oks', 200);
};
window.leave = (after = 0) => send({ type: 'leave', text: 'Found 3 fresh blocks. 41 still Ok.', detail: '41 of 44 Ok', found: true }, after);
window.acquireVsCodeApi = () => ({ postMessage: ({ type }) => { console.log(type); if (type === 'ready') nap(); if (type === 'left') document.title = 'left'; } });
`;

createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (request.method === 'POST') {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(await receive(JSON.parse(text))));
  } else if (['/webview.js', '/raccoon.js'].includes(url.pathname) || url.pathname === '/webview.css') {
    response.setHeader('Content-Type', url.pathname.endsWith('js') ? 'text/javascript' : 'text/css');
    response.end(readFileSync(path.join(dist, url.pathname)));
  } else {
    // The raccoon of the side bar is at /raccoon; `play`, `leave` and `nap` in the console move it.
    const script = url.pathname === '/raccoon' ? 'raccoon' : 'webview';
    const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Racoon</title>
<style>:root{${THEMES[theme]}--vscode-font-family:'Segoe UI',sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Consolas,monospace;--vscode-editor-font-size:14px}</style>
<link rel="stylesheet" href="/webview.css"></head>
<body class="vscode-${theme}"><div id="app"></div><script>${script === 'webview' ? SHIM : RACCOON_SHIM}</script><script src="/${script}.js"></script></body></html>`);
  }
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}/?theme=dark  (or light)`));
