import { createHash } from 'node:crypto';

/**
 * Reads the declarations of a file from its syntax tree. Loading the parsers is for others to do:
 * until then, and for every other language, `symbols.ts` reads the text itself.
 */

/** What is used of a node in the tree. */
interface SyntaxNode {
  readonly id: number;
  readonly type: string;
  readonly text: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: { readonly row: number; readonly column: number };
  readonly endPosition: { readonly row: number; readonly column: number };
  readonly parent: SyntaxNode | null;
  readonly namedChildren: readonly (SyntaxNode | null)[];
  childForFieldName(name: string): SyntaxNode | null;
}

export type Kind = 'function' | 'class' | 'namespace' | 'type' | 'suite' | 'part';

/** Rows are counted from 0, the last one included. */
export interface Declaration {
  readonly name: string;
  readonly kind: Kind;
  readonly start: number;
  readonly end: number;
  readonly parent: Declaration | null;
  /** Right in the file, or in its container, and not inside a condition or a call. */
  readonly direct: boolean;
  readonly children: Declaration[];
}

export interface Outline {
  readonly declarations: readonly Declaration[];
  /** Rows with nothing but comments, or what is written above a declaration. */
  readonly trivia: ReadonlySet<number>;
}

const FUNCTIONS = '(arrow_function) (function_expression) (generator_function)';
const VALUES = `${FUNCTIONS} (parenthesized_expression [${FUNCTIONS}])`;
/** `function () {…} as Handler`, and `as unknown as Handler`. */
const CAST_VALUES = `${VALUES} (as_expression [${VALUES}]) (as_expression (as_expression [${VALUES}])) (satisfies_expression [${VALUES}])`;

/** @param values what a function may look like where it is given a name */
const javascript = (values: string) => `
  [(comment) (decorator)] @trivia
  [(function_declaration) (generator_function_declaration) (method_definition)] @function
  (class_declaration) @class
  (variable_declarator value: [${values}]) @function
  (variable_declarator value: (class)) @class
  (variable_declarator value: (call_expression arguments: (arguments [(arrow_function) (function_expression)]))) @wrapped
  (variable_declarator value: (call_expression arguments: (arguments (call_expression arguments: (arguments [(arrow_function) (function_expression)]))))) @wrapped
  (assignment_expression left: [(member_expression) (identifier)] right: [${values}]) @function
  (assignment_expression left: (member_expression) right: (class)) @class
  (export_statement value: [${values}]) @function
  (export_statement value: (class)) @class
  (pair value: [${values}]) @function
  (call_expression arguments: (arguments . [(string) (template_string)] [(arrow_function) (function_expression)])) @test
`;

const TYPESCRIPT = `
  ${javascript(CAST_VALUES)}
  [(function_signature) (export_statement (function_signature))] @trivia
  (abstract_class_declaration) @class
  (public_field_definition value: [${CAST_VALUES}]) @function
  [(interface_declaration) (enum_declaration) (type_alias_declaration)] @type
  [(internal_module) (module)] @namespace
`;

interface Language {
  readonly files: RegExp;
  /** Each capture is called by the kind of declaration it finds. */
  readonly query: string;
  /** After a mistake in the code the indentation tells more than a damaged tree; braces do not. */
  readonly isIndented?: true;
}

/** By the name of their parser. */
export const LANGUAGES: Readonly<Record<string, Language>> = {
  javascript: {
    files: /\.(?:[cm]?js|jsx)$/i,
    query: `${javascript(VALUES)} (field_definition value: [${VALUES}]) @function`,
  },
  typescript: { files: /\.[cm]?ts$/i, query: TYPESCRIPT },
  tsx: { files: /\.tsx$/i, query: TYPESCRIPT },
  python: {
    files: /\.pyi?$/i,
    isIndented: true,
    query: '(comment) @trivia (function_definition) @function (class_definition) @class',
  },
  go: {
    files: /\.go$/i,
    query: '(comment) @trivia [(function_declaration body: (_)) (method_declaration body: (_))] @function [(type_spec) (type_alias)] @type',
  },
  java: {
    files: /\.java$/i,
    query: `
      [(line_comment) (block_comment)] @trivia
      [(method_declaration body: (_)) (constructor_declaration) (compact_constructor_declaration)] @function
      [(class_declaration) (record_declaration)] @class
      [(interface_declaration) (enum_declaration) (annotation_type_declaration)] @type
    `,
  },
  'c-sharp': {
    files: /\.cs$/i,
    query: `
      (comment) @trivia
      [(method_declaration body: (_)) (constructor_declaration) (destructor_declaration) (local_function_statement)] @function
      [(class_declaration) (struct_declaration) (record_declaration)] @class
      [(interface_declaration) (enum_declaration)] @type
      (namespace_declaration) @namespace
    `,
  },
  rust: {
    files: /\.rs$/i,
    query: `
      [(line_comment) (block_comment) (attribute_item)] @trivia
      (function_item) @function
      [(struct_item) (trait_item) (impl_item) (mod_item body: (_))] @class
      [(enum_item) (union_item) (type_item)] @type
    `,
  },
  php: {
    files: /\.php$/i,
    query: `
      (comment) @trivia
      [(function_definition) (method_declaration body: (_))] @function
      [(class_declaration) (trait_declaration)] @class
      [(interface_declaration) (enum_declaration)] @type
      (namespace_definition body: (_)) @namespace
    `,
  },
  ruby: {
    files: /\.(?:rb|rake)$/i,
    isIndented: true,
    query: '(comment) @trivia [(method) (singleton_method)] @function [(class) (module)] @class',
  },
};

export function languageOf(path: string): string | null {
  return Object.keys(LANGUAGES).find((name) => LANGUAGES[name]!.files.test(path)) ?? null;
}

const TEST = /^(describe|context|suite|it|test)\b/;
const LONGEST_TITLE = 60;

/** The text of a string, on one line and not too long. */
function titleOf(text: string): string {
  const title = text.slice(1, -1).replaceAll('`', "'").replace(/\s+/g, ' ');
  return title.length > LONGEST_TITLE ? `${title.slice(0, LONGEST_TITLE - 1)}…` : title;
}

const COMPONENT = /^[A-Z][\w$]*[a-z][\w$]*$/;

/** What may be around a declaration: they start and end together. */
const WRAPPERS = new Set([
  'export_statement', 'decorated_definition', 'ambient_declaration', 'expression_statement', 'global_statement',
  // Ruby: `private def total`.
  'argument_list', 'call',
]);
/** Several of them can share a statement: `const a = …, b = …`. */
const SHARED = new Set(['variable_declarator', 'type_spec', 'type_alias']);
/** What may be between a declaration and its container. */
const BODIES = new Set([
  ...WRAPPERS, 'lexical_declaration', 'variable_declaration', 'class', 'class_body', 'declaration_list', 'block', 'statement_block',
  'body_statement', 'compound_statement', 'singleton_class', 'preproc_if', 'preproc_else', 'preproc_elif',
]);
/** The same, in a group of tests. */
const CALLBACK = new Set(['arguments', 'arrow_function', 'function_expression']);

function describe(node: SyntaxNode, capture: string): { name: string; kind: Kind } | null {
  if (capture === 'test') {
    const called = TEST.exec(node.childForFieldName('function')?.text ?? '');
    if (!called) return null;
    const name = `${called[1]}('${titleOf(node.childForFieldName('arguments')?.namedChildren[0]?.text ?? '')}')`;
    return { name, kind: /^(?:it|test)$/.test(called[1]!) ? 'part' : 'suite' };
  }
  const kind = capture === 'wrapped' ? 'function' : capture as Kind;
  const left = node.childForFieldName('left');
  // `type` is what a Rust `impl` is for, and `property` a field of a class in JavaScript.
  const named = node.type === 'assignment_expression'
    // In `module.exports = class Cart` the second name says more.
    ? node.childForFieldName('right')?.childForFieldName('name') ?? left?.childForFieldName('property') ?? left
    : node.childForFieldName('name') ?? node.childForFieldName('key') ?? node.childForFieldName('property') ?? node.childForFieldName('type');
  // `'saves the file': async () => {…}` is called by a sentence, like a test.
  if (named?.type === 'string' && /\s/.test(named.text)) return { name: `'${titleOf(named.text)}'`, kind: kind === 'function' ? 'part' : kind };
  const text = named?.text.replace(/<[^]*$/, '').replace(/^(['"])(.*)\1$/, '$2').trim() ??
    (node.type === 'export_statement' ? 'default' : '');
  if (text === '' || /\s/.test(text)) return null;
  // Other calls just make a value.
  if (capture === 'wrapped' && !COMPONENT.test(text)) return null;
  // In Go a method is written outside its type, and many types have one with the same name.
  const receiver = /^\(\s*(?:\w+\s+)?\*?\s*(\w+)/.exec(node.childForFieldName('receiver')?.text ?? '')?.[1];
  return { name: receiver ? `${receiver}.${text}` : node.type === 'destructor_declaration' ? `~${text}` : text, kind };
}

/** The whole statement: with `export`, decorators and `const`. */
function statementOf(node: SyntaxNode): SyntaxNode {
  let whole = node;
  const { parent } = node;
  if (SHARED.has(node.type) && parent && parent.namedChildren.filter((child) => child?.type === node.type).length === 1) whole = parent;
  while (whole.parent && WRAPPERS.has(whole.parent.type)) whole = whole.parent;
  return whole;
}

function lastRow({ startPosition, endPosition }: SyntaxNode): number {
  return endPosition.column === 0 && endPosition.row > startPosition.row ? endPosition.row - 1 : endPosition.row;
}

/** Whether nothing else is on its lines: a comment after some code does not make that code a comment. */
function isAlone({ startPosition: from, endPosition: to }: SyntaxNode, lines: readonly string[]): boolean {
  return lines[from.row]!.slice(0, from.column).trim() === '' && /^[\s;]*$/.test(lines[to.row]?.slice(to.column) ?? '');
}

/** Puts what a query found in order, each declaration inside the one around it. */
export function outlineFrom(captures: readonly { readonly name: string; readonly node: SyntaxNode }[], lines: readonly string[]): Outline {
  const trivia = new Set<number>();
  const found: { node: SyntaxNode; whole: SyntaxNode; name: string; kind: Kind }[] = [];
  for (const { name: capture, node } of captures) {
    if (capture === 'trivia') {
      if (isAlone(node, lines) || lastRow(node) < node.endPosition.row) for (let row = node.startPosition.row; row <= lastRow(node); row++) trivia.add(row);
      continue;
    }
    const described = describe(node, capture);
    if (described) found.push({ node, whole: statementOf(node), ...described });
  }
  found.sort((a, b) => a.whole.startIndex - b.whole.startIndex || b.whole.endIndex - a.whole.endIndex);

  const declarations: Declaration[] = [];
  const open: { declaration: Declaration; node: SyntaxNode; whole: SyntaxNode }[] = [];
  for (const { node, whole, name, kind } of found) {
    while (open.length > 0 && open.at(-1)!.whole.endIndex <= whole.startIndex) open.pop();
    const around = open.at(-1);
    // Found in two ways.
    if (around?.whole.id === whole.id) continue;
    const parent = around?.declaration ?? null;
    // Options with functions in them, such as `onClick`, belong to the function that passes them on.
    if (node.type === 'pair' && parent && parent.kind !== 'class' && parent.kind !== 'namespace') continue;
    let step = whole.parent;
    while (step?.parent && step.id !== around?.node.id && (BODIES.has(step.type) || (parent?.kind === 'suite' && CALLBACK.has(step.type)))) step = step.parent;
    const declaration: Declaration = {
      name, kind, parent, children: [], start: whole.startPosition.row, end: lastRow(whole),
      direct: around ? step?.id === around.node.id : !step?.parent,
    };
    (parent?.children ?? declarations).push(declaration);
    open.push({ declaration, node, whole });
  }
  return { declarations, trivia };
}

type Parse = (text: string, lines: readonly string[]) => Outline | null;
const parsers = new Map<string, Parse>();

/** @param parse gives null for a text it does not understand */
export function setParser(language: string, parse: Parse): void {
  parsers.set(language, parse);
}

/** Longer files are data, or were written by a program. So are those with such lines, on average. */
const LONGEST = 1_000_000;
const LONGEST_LINES = 500;
const REMEMBERED = 5000;
const outlines = new Map<string, Outline | null>();

/** The declarations of a file, or null when only the text can tell. */
export function outlineOf(path: string, lines: readonly string[]): Outline | null {
  const language = languageOf(path);
  const parse = language === null ? undefined : parsers.get(language);
  if (!parse) return null;
  // On disk and in Git the ends of the lines may differ; for the code they mean the same.
  const text = lines.join('\n').replaceAll('\r\n', '\n');
  if (text.length > LONGEST || text.length > lines.length * LONGEST_LINES) return null;
  // The same files are read again after every change in the project.
  const key = createHash('sha256').update(`${language}\0${text}`).digest('base64');
  let outline = outlines.get(key);
  if (outline === undefined) outline = parse(text, lines);
  // The ones used last are kept.
  outlines.delete(key);
  outlines.set(key, outline);
  if (outlines.size > REMEMBERED) outlines.delete(outlines.keys().next().value!);
  return outline;
}
