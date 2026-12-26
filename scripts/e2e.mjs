// Runs the e2e suite inside a real VS Code, isolated from the user's profile.
// With --link the project is opened through a symbolic link.
// Set VSCODE_PATH to choose the executable; otherwise the installed one is used.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listFiles, PackageManager } from '@vscode/vsce';

/** A whole run takes over a minute. */
const TIMEOUT_MS = 180_000;

function findVSCode() {
  if (process.env.VSCODE_PATH) return process.env.VSCODE_PATH;
  if (process.platform === 'win32') {
    const found = execFileSync('where.exe', ['code.cmd'], { encoding: 'utf8' });
    const launcher = found.split(/\r?\n/)[0];
    const executable = path.join(path.dirname(launcher), '..', 'Code.exe');
    if (existsSync(executable)) return executable;
  }
  if (process.platform === 'darwin') {
    const executable = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron';
    if (existsSync(executable)) return executable;
  }
  throw new Error('VS Code not found. Set VSCODE_PATH to its executable.');
}

/**
 * Makes the pages of VS Code behave as if their window had the focus. While somebody works in another
 * window the system leaves this one in the background, and what the tests type in a comment box
 * would go to the code.
 */
function keepFocused(address) {
  const browser = new WebSocket(address);
  let id = 0;
  const send = (method, params, sessionId) => browser.send(JSON.stringify({ id: ++id, method, params, sessionId }));
  browser.addEventListener('open', () => send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }));
  browser.addEventListener('message', ({ data }) => {
    const { method, params } = JSON.parse(data);
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'page') {
      send('Emulation.setFocusEmulationEnabled', { enabled: true }, params.sessionId);
    }
  });
}

function show(results) {
  for (const { name, error, skipped } of results) {
    if (error) console.log(`✖ ${name}\n${error}`);
    else console.log(skipped ? `- ${name} (skipped: ${skipped})` : `✔ ${name}`);
  }
}

const root = path.resolve(import.meta.dirname, '..');
const temp = await mkdtemp(path.join(tmpdir(), 'racoon-e2e-'));
const workspace = path.join(temp, 'workspace');
const opened = process.argv.includes('--link') ? path.join(temp, 'link') : workspace;
const extension = path.join(temp, 'extension');
const resultFile = path.join(temp, 'result.json');
let failed = true;

try {
  // Only what gets installed: a file missing from the package has to fail here too.
  for (const file of await listFiles({ cwd: root, packageManager: PackageManager.None })) {
    await cp(path.join(root, file), path.join(extension, file));
  }
  await mkdir(workspace);
  // A junction, on Windows: it needs no special rights.
  if (opened !== workspace) await symlink(workspace, opened, 'junction');
  const git = (...args) => execFileSync('git', args, { cwd: workspace });
  const order = path.join(workspace, 'order.ts');
  const code = ['calcTotal', 'saveOrder']
    .map((name) => `export function ${name}() {\n${'  step();\n'.repeat(10)}}\n`)
    .join('\n');
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  await writeFile(order, code);
  git('add', '-A');
  git('commit', '-qm', 'start');
  // The agent's work: two functions changed, one file added.
  await writeFile(order, code.replaceAll('{\n  step();', '{\n  changed();'));
  await writeFile(path.join(workspace, 'validate.ts'), 'export function validate() {\n  return true;\n}\n');

  // Its show covers the list for a few seconds; the test about it turns it on.
  await mkdir(path.join(temp, 'user', 'User'), { recursive: true });
  await writeFile(path.join(temp, 'user', 'User', 'settings.json'), JSON.stringify({ 'racoon.showRaccoon': false }));

  // An inherited value would make Code.exe start as plain Node.
  const env = { ...process.env, RACOON_E2E_RESULT: resultFile };
  for (const key of Object.keys(env)) {
    if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete env[key];
  }

  const child = spawn(
    findVSCode(),
    [
      opened,
      `--extensionDevelopmentPath=${extension}`,
      `--extensionTestsPath=${path.join(root, 'dist', 'e2e', 'index.js')}`,
      `--user-data-dir=${path.join(temp, 'user')}`,
      `--extensions-dir=${path.join(temp, 'extensions')}`,
      '--disable-extensions',
      '--disable-updates',
      '--disable-workspace-trust',
      '--disable-telemetry',
      '--skip-welcome',
      '--skip-release-notes',
      '--verbose',
      '--remote-debugging-port=0',
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  let isFocused = false;
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      const { running, results = [] } = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : {};
      show(results);
      reject(new Error(`VS Code did not finish within ${TIMEOUT_MS / 1000}s. ${running ? `It stopped at: ${running}` : 'No test has started.'}`));
    }, TIMEOUT_MS);
    const collect = (chunk) => {
      output += chunk;
      const address = isFocused ? null : /DevTools listening on (ws:\S+)\s/.exec(output);
      if (address) {
        isFocused = true;
        keepFocused(address[1]);
      }
      // VS Code would wait 30s for its installer before giving up.
      if (output.includes('vscode-updating is held')) {
        clearTimeout(timer);
        child.kill();
        reject(new Error('VS Code has a pending update. Restart it, then run the tests again.'));
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

  // The suite must report explicitly: a clean exit alone does not prove it ran.
  if (!existsSync(resultFile)) {
    throw new Error(`No test result (exit code ${exitCode}).\n${output.slice(-3000)}`);
  }
  const { version, running, results } = JSON.parse(await readFile(resultFile, 'utf8'));
  console.log(`VS Code ${version}`);
  show(results);
  if (running) console.log(`✖ VS Code closed during: ${running}`);
  failed = running !== undefined || exitCode !== 0 || results.length === 0 || results.some((result) => result.error);
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(
    (error) => console.warn(`Could not remove ${temp}: ${error.message}`),
  );
}
process.exitCode = failed ? 1 : 0;
