import * as vscode from 'vscode';
import type { LineView } from '../../shared/protocol.ts';

const DARK: Record<string, string> = {
  keyword: '#569cd6', string: '#ce9178', comment: '#7ca668', number: '#b5cea8',
  function: '#dcdcaa', type: '#4ec9b0', property: '#9cdcfe',
};
const LIGHT: Record<string, string> = {
  keyword: '#0000ff', string: '#a31515', comment: '#007100', number: '#096d48',
  function: '#795e26', type: '#267f99', property: '#001080',
};
const SIGN = { added: '+', removed: '-', context: ' ', gap: ' ' } as const;
const SIDE = { added: 'inserted', removed: 'removed' } as const;
/** Changed lines are padded to the same width, up to this many characters. */
const WIDTH = 120;

function escape(text: string): string {
  return text.replace(/[&<>"'`]/g, (character) => `&#${character.charCodeAt(0)};`);
}

function columns(text: string): number {
  return [...text].reduce((sum, character) => sum + (character === '\t' ? 4 : 1), 0);
}

/**
 * Appends changed lines with a background, as in a diff. A comment shows HTML only
 * through VS Code's own filter, which keeps these spans and nothing that can run.
 */
export function appendChanges(target: vscode.MarkdownString, lines: readonly LineView[]): void {
  const { kind: theme } = vscode.window.activeColorTheme;
  const light = theme === vscode.ColorThemeKind.Light || theme === vscode.ColorThemeKind.HighContrastLight;
  const colors = light ? LIGHT : DARK;
  const texts = lines.map((line) => line.spans.map(([text]) => text).join(''));
  const width = Math.min(Math.max(...texts.map(columns)), WIDTH);

  const rows = lines.map(({ kind, spans }, index) => {
    const side = kind === 'added' || kind === 'removed' ? SIDE[kind] : null;
    const code = spans.map(([text, style, mark]) => {
      const css = [
        colors[style] && `color:${colors[style]};`,
        mark && side && `background-color:var(--vscode-diffEditor-${side}TextBackground);`,
      ].filter(Boolean).join('');
      return css ? `<span style="${css}">${escape(text)}</span>` : escape(text);
    }).join('');
    const row = `${SIGN[kind]} ${code}`;
    if (!side) return row;
    const padding = ' '.repeat(Math.max(width - columns(texts[index]!), 0) + 1);
    return `<span style="background-color:var(--vscode-diffEditor-${side}LineBackground);">${row}${padding}</span>`;
  });
  target.supportHtml = true;
  target.appendMarkdown(`\n\n<pre>${rows.join('\n')}</pre>\n\n`);
}
