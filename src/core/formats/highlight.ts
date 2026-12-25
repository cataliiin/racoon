import { common, createLowlight } from 'lowlight';

export type Token = readonly [text: string, style: string];

const lowlight = createLowlight(common);
const MAX_LENGTH = 400_000;

const LANGUAGES: Record<string, string> = {
  mts: 'typescript', cts: 'typescript', mjs: 'javascript', cjs: 'javascript',
  vue: 'xml', svelte: 'xml', html: 'xml', htm: 'xml', svg: 'xml', yml: 'yaml', md: 'markdown',
  h: 'c', hpp: 'cpp', cc: 'cpp', cs: 'csharp', kt: 'kotlin', kts: 'kotlin', py: 'python',
  rs: 'rust', rb: 'ruby', sh: 'bash', toml: 'ini', jsonc: 'json', webmanifest: 'json',
};

const STYLES: [RegExp, string][] = [
  [/^hljs-(?:comment|quote)$/, 'comment'],
  [/^hljs-(?:string|regexp|addition)$/, 'string'],
  [/^hljs-(?:keyword|literal|operator|selector-tag|name|tag|section)$/, 'keyword'],
  [/^hljs-(?:number|symbol|bullet)$/, 'number'],
  [/^hljs-(?:type|built_in|class|selector-class|selector-id)$/, 'type'],
  [/^hljs-(?:attr|attribute|property|variable|template-variable|params|meta)$/, 'property'],
];

interface Node {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: Node[];
}

function styleOf(node: Node): string | null {
  const names = Array.isArray(node.properties?.className) ? node.properties.className : [];
  if (names.includes('hljs-title')) return names.includes('class_') ? 'type' : 'function';
  for (const name of names) {
    const style = STYLES.find(([pattern]) => pattern.test(String(name)));
    if (style) return style[1];
  }
  return null;
}

/** Splits a whole file into styled lines. Null when the language is unknown. */
export function highlightLines(path: string, code: string): Token[][] | null {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const language = LANGUAGES[extension] ?? extension;
  if (code.length > MAX_LENGTH || !lowlight.registered(language)) return null;

  const lines: Token[][] = [[]];
  const visit = (node: Node, inherited: string): void => {
    const style = styleOf(node) ?? inherited;
    if (node.type === 'text') {
      (node.value ?? '').split('\n').forEach((text, index) => {
        if (index > 0) lines.push([]);
        if (text !== '') lines.at(-1)!.push([text, style]);
      });
    }
    for (const child of node.children ?? []) visit(child, style);
  };
  visit(lowlight.highlight(language, code) as Node, '');
  return lines;
}
