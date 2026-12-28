import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { copyParsers } from '../../scripts/parsers.ts';
import { hunkNamer } from '../../src/core/code/names.ts';
import { splitFile } from '../../src/core/code/splitFile.ts';
import { LANGUAGES, outlineOf } from '../../src/core/code/syntax.ts';
import type { DiffLine } from '../../src/core/types.ts';
import { loadParsers, useParsers } from '../../src/parsers/parsers.ts';

let parsers: string;
before(async () => {
  parsers = await mkdtemp(path.join(tmpdir(), 'racoon-parsers-'));
  await copyParsers(parsers);
  useParsers(parsers);
  await loadParsers(['a.js', 'a.ts', 'a.tsx', 'a.py', 'a.go', 'a.java', 'a.cs', 'a.rs', 'a.php', 'a.rb', 'a.c', 'a.cpp', 'a.txt']);
});
after(() => rm(parsers, { recursive: true, force: true }));

/** The names of the blocks, after checking that a parser read the file and that they cover it without a gap. */
function labels(file: string, code: string): (string | null)[] {
  const lines = code.split('\n');
  assert.ok(outlineOf(file, lines), `${file} was not read by a parser`);
  const segments = splitFile(file, lines);
  assert.deepEqual(segments.flatMap(({ start, end }) => lines.slice(start, end)), lines);
  assert.ok(segments.every(({ start, end }) => end > start));
  return segments.map(({ label }) => label);
}

/** The name for a change to the line marked with `<<`. With `-<<` the line is one that was removed. */
function named(file: string, code: string): string | null {
  const all = code.split('\n');
  const at = all.findIndex((line) => line.includes('<<'));
  const isRemoved = all[at]!.includes('-<<');
  const lines = all.map((line) => line.replace(/-?<</, ''));
  const now = isRemoved ? lines.toSpliced(at, 1) : lines;
  const from = Math.max(0, at - 3);
  const hunk = lines.slice(from, at + 4).map((text, index): DiffLine => {
    const row = from + index;
    if (row === at) return isRemoved ? { kind: 'removed', text, oldNo: row + 1 } : { kind: 'added', text, newNo: row + 1 };
    return { kind: 'context', text, oldNo: row + 1, newNo: row + 1 - Number(isRemoved && row > at) };
  });
  return hunkNamer(file, now)(hunk, from);
}

const LONG = Array.from({ length: 30 }, () => '    go();').join('\n');

test('every parser loads', () => {
  assert.equal(Object.keys(LANGUAGES).length, 12);
  for (const [file, code] of Object.entries({
    'a.js': 'x();', 'a.jsx': 'x(<b/>);', 'a.mts': 'x<T>();', 'a.tsx': 'x(<b/>);', 'a.py': 'x()', 'a.go': 'package a', 'a.java': 'class A {}',
    'a.cs': 'class A {}', 'a.rs': 'fn a() {}', 'a.php': '<?php a();', 'a.rb': 'a',
    'a.c': 'int a;', 'a.h': 'int a;', 'a.cc': 'int a;', 'a.cpp': 'int a;', 'a.hpp': 'int a;',
  })) assert.ok(outlineOf(file, [code]), file);
  assert.equal(outlineOf('a.txt', ['x']), null);
});

test('what the text alone gets wrong', () => {
  const text = 'const page = `\nfunction fake() {\n}\n`;\n';
  assert.deepEqual(labels('a.ts', `function one() {\n  return \`\nfunction fake() {}\n\`;\n}\n${text}\nexport async function two<\n  T,\n>(a: T) {\n}\n`), ['one()', null, 'two()']);
  assert.deepEqual(
    labels('a.ts', `class Cart {\n  #a = 1;\n\n  #load() {\n${LONG}\n  }\n\n  save(\n    done: () => void,\n  ): void {\n${LONG}\n  }\n}\n`),
    ['Cart', 'Cart.#load()', 'Cart.save()'],
  );
  assert.deepEqual(labels('a.py', 'def one():\n    x = """\ndef fake():\n"""\n    return x\n\n@cache\ndef two(\n    a,\n):\n    pass\n'), ['one()', 'two()']);
  assert.deepEqual(labels('a.go', 'package a\n\nfunc One() string {\n\treturn `\nfunc fake() {\n`\n}\n\n// Docs.\nfunc (r *Repo) Two() {\n}\n'), [null, 'One()', 'Repo.Two()']);
});

test('other languages', () => {
  assert.deepEqual(labels('a.java', `package a;\n\nclass Shop {\n  Shop() {\n${LONG}\n  }\n\n  @Override\n  public <R> R map(\n      int a) {\n${LONG}\n  }\n}\n`), [null, 'Shop.Shop()', 'Shop.map()']);
  assert.deepEqual(labels('a.cs', 'using System;\n\nnamespace Shop\n{\n    class A\n    {\n    }\n\n    class B\n    {\n    }\n}\n'), [null, 'A', 'B']);
  assert.deepEqual(labels('a.rs', "use a::b;\n\nimpl<T> Store<T> for Order\nwhere\n    T: Clone,\n{\n    fn save(&self) {\n    }\n}\n\n#[test]\nfn works() {\n}\n"), [null, 'Order', 'works()']);
  assert.deepEqual(labels('a.php', '<?php\nnamespace App;\n\nclass Order\n{\n}\n\nfunction total(array $a): int\n{\n    return 1;\n}\n'), [null, 'Order', 'total()']);
  assert.deepEqual(labels('a.rb', "require 'x'\n\nmodule Shop\n  def self.find(id)\n  end\nend\n\ndef paid?\nend\n"), [null, 'Shop', 'paid?()']);
});

test('C', () => {
  assert.deepEqual(
    labels('a.c', '#include <a.h>\n\nstruct cart {\n  int total;\n};\n\n// Docs.\nstatic struct cart *\nfind(int class, int new)\n{\n  return 0;\n}\n\nint old(a)\n  int a;\n{\n  return a;\n}\n'),
    [null, 'find()', 'old()'],
  );
  assert.equal(named('a.c', 'typedef struct node {\n  int a;<<\n} node_t;\n'), 'node_t');
  assert.equal(named('a.c', 'enum color {\n  RED,<<\n};\n'), 'color');
  assert.equal(named('a.c', 'int (*pick(int a))(int)\n{\n  return 0;<<\n}\n'), 'pick()');
  assert.deepEqual(
    labels('a.c', '#ifdef FAST\nint one(void) {\n}\n#else\nint one(void) {\n}\n#endif\n\nint two(void) {\n}\n').length, 3,
    'the conditions stay with the functions',
  );
});

test('C++', () => {
  assert.deepEqual(
    labels('a.h', `#ifndef CART_H\n#define CART_H\n\nnamespace shop {\n\nclass Cart : public Base {\npublic:\n  Cart() {}\n\nprivate:\n  // Docs.\n  int total() const {\n${LONG}\n  }\n\n  template <typename T>\n  T &map(T a) {\n${LONG}\n  }\n};\n\ntemplate <>\nstruct hash<Cart> {\n};\n\n}\n\n#endif\n`),
    [null, 'Cart.Cart()', 'Cart.total()', 'Cart.map()', 'hash'],
  );
  assert.deepEqual(labels('a.cpp', 'namespace {\nint one() {\n}\n}\n\nextern "C" {\nint two() {\n}\n}\n').filter((label) => label !== null), ['one()', 'two()']);
  const body = ' {\n  go();<<\n}\n';
  for (const [code, name] of [
    ['int *Cart::find(int a) const', 'Cart::find()'],
    ['template <class T>\nint List<Map<T>>::size()', 'List::size()'],
    ['Cart::Cart(int a) : a_(a)', 'Cart::Cart()'],
    ['Cart::~Cart()', 'Cart::~Cart()'],
    ['bool operator<(const A &a, const A &b)', 'operator<()'],
    ['Cart::operator bool() const', 'Cart::operator bool()'],
    ['auto total() -> int', 'total()'],
  ] as const) assert.equal(named('a.cpp', code + body), name, code);
});

test('macros in C and C++', () => {
  const body = ' {\n  go();<<\n}\n';
  for (const [code, name] of [
    ['SHOP_API int total(int a)', 'total()'],
    ['void Cart::save() const SHOP_NOEXCEPT', 'Cart::save()'],
    ['SHOP_API static const Cart *find(int a)', 'find()'],
    ['static SHOP_INLINE unsigned\nsize(int a)', 'size()'],
    ['static SHOP_INLINE size_t\nsize(int a)', 'size()'],
    ['int Cart :: find(int a)', 'Cart::find()'],
    ['SHOP_API constexpr T operator()(const T &a) const noexcept(FAST<T>)', 'operator()()'],
    ['SHOP_API Cart Cart::operator+(const Cart &a)', 'Cart::operator+()'],
    ['static int SHOP_NOINLINE(save)(int a)', 'save()'],
    ['TEST(Cart, Adds)', 'TEST(Cart, Adds)'],
    ['TEST_CASE("adds", "[cart]")', 'TEST_CASE("adds", "[cart]")'],
  ] as const) assert.equal(named('a.cpp', code + body), name, code);
  assert.equal(named('a.c', `SYSCALL_DEFINE2(read, unsigned int, fd, char *, buf)${body}`), 'SYSCALL_DEFINE2(read, unsigned int, fd, char *, buf)');
  assert.equal(named('a.cpp', `SHOP_DECLARE(a)\nTEST(Cart, Adds)${body}`), 'TEST(Cart, Adds)', 'a line of its own is not the end of the one above');
  const cart = (head: string) => `class ${head} {\npublic:\n  void save() {\n    go();<<\n  }\n};\n`;
  for (const head of ['SHOP_API Cart', 'SHOP_API Cart final : public Base', 'SHOP_ALIGN(8) SHOP_API Cart', 'Cart', 'Cart final']) {
    assert.equal(named('a.h', cart(head)), 'Cart.save()', head);
  }
  assert.equal(named('a.h', cart('CART final')), 'CART.save()', 'a name in capitals is not a macro');
  for (const name of ['Cart', '~Cart']) assert.equal(named('a.h', `class Cart {\n  int a;\n  SHOP_INLINE ${name}() {\n    go();<<\n  }\n};\n`), `Cart.${name}()`);
  assert.equal(named('a.h', 'class URL {\n  URL(int a) {\n    go();<<\n  }\n};\n'), 'URL.URL()');
  assert.equal(named('a.c', 'void run() {\n  int a = 1;\n  each(b, list) {\n    go();<<\n  }\n}\n'), 'run()');
});

test('tests, components and code in one line', () => {
  assert.deepEqual(
    labels('a.test.ts', `import a from 'a';\n\ndescribe('cart', () => {\n  beforeEach(reset);\n\n  it('adds', () => {\n${LONG}\n  });\n\n  it.each([1])('takes %s', (n) => {\n${LONG}\n  });\n});\n`),
    [null, "describe('cart')", "it('adds')", "it('takes %s')"],
  );
  assert.deepEqual(
    labels('a.tsx', 'export const Card = React.memo(({ a }) => {\n  return <b/>;\n});\n\nconst LIMIT = compute(() => {\n});\n\nexport const Field = forwardRef<A, B>((props, ref) => null);\n'),
    ['Card()', null, 'Field()'],
  );
  assert.deepEqual(
    labels('a.js', `module.exports = class Cart extends Base {\n  one () {\n${LONG}\n  }\n\n  [TWO] () {\n${LONG}\n  }\n}\n\nexports.load = function () {\n}\n`),
    ['Cart.one()', 'Cart.[TWO]()', 'load()'],
  );
  assert.deepEqual(labels('a.js', 'function a() {} function b() {}\nfunction c() {}\n'), ['a()', 'c()']);
});

test('a function has a name however it is given one', () => {
  const body = ' {\n    go();<<\n  }';
  for (const [file, code, name] of [
    ['a.js', `class Cart {\n  load = async (id) =>${body};\n}\n`, 'Cart.load()'],
    ['a.js', `class Cart {\n  #load = function ()${body};\n}\n`, 'Cart.#load()'],
    ['a.js', `let later;\nlater = () =>${body};\n`, 'later()'],
    ['a.js', `const load = (function ()${body});\n`, 'load()'],
    ['a.ts', `const load = function (this: Cart)${body} as unknown as Loader;\n`, 'load()'],
    ['a.ts', `const load = ((id: string) =>${body}) satisfies Loader;\n`, 'load()'],
    ['a.ts', `class Cart {\n  load = (() =>${body}) as Loader;\n}\n`, 'Cart.load()'],
    ['a.ts', `const tests = {\n  'saves the file, twice': async () =>${body},\n};\n`, "'saves the file, twice'"],
    ['a.ts', `const on = {\n  'user:created': async () =>${body},\n};\n`, 'user:created()'],
    // Called right away, it is not a function that has this name.
    ['a.js', `const page = (function ()${body})();\n`, null],
  ] as const) assert.equal(named(file, code), name, code);
});

test('what was deleted is named from the old version, where only a parser knows it', () => {
  const removed = (file: string, before: string, gone: string, after: string) => {
    const [above, middle] = [before.split('\n').slice(0, -1), gone.split('\n').slice(0, -1)];
    const lines = middle.map((text, index): DiffLine => ({ kind: 'removed', text, oldNo: above.length + index + 1 }));
    return hunkNamer(file, (before + after).split('\n'), (before + gone + after).split('\n'))(lines, above.length);
  };
  assert.equal(removed('a.ts', 'class Cart {\n', '  async load(\n    id: string,\n  ): Promise<void> {\n    go();\n  }\n', '}\n'), 'Cart.load()');
  assert.equal(removed('a.js', 'a();\n', 'exports.load = function (id) {\n  go();\n};\n', 'b();\n'), 'load()');
  assert.equal(removed('a.ts', 'a();\n', 'const load = (options: {\n  id: string;\n}) => {\n  go();\n};\n', 'b();\n'), 'load()');
  assert.equal(removed('a.ts', 'import {\n', '  type Cart, load,\n', "  save,\n} from './a.ts';\n"), null);
});

test('a change is named by the innermost declaration', () => {
  const cart = (inside: string) => `class Cart {\n  total() {\n    const x = 1;\n${inside}\n    return x;\n  }\n\n  save() {}\n}\n`;
  assert.equal(named('a.ts', cart('    go();<<')), 'Cart.total()');
  assert.equal(named('a.ts', cart('    go();-<<')), 'Cart.total()');
  assert.equal(named('a.ts', 'const a = 1;\n\nfunction one() {\n}\n\n/** Docs. */<<\nfunction two() {\n}\n'), 'two()');
  assert.equal(named('a.ts', 'function one() {\n}\n\nconst a = 1;<<\n\nfunction two() {\n}\n'), null);
  assert.equal(named('a.ts', 'function one() {\n}\n\nfunction gone() {}-<<\n\nfunction two() {\n}\n'), 'gone()');
  assert.equal(named('a.rs', 'impl Order {\n    fn total(&self) -> u32 {\n        1<<\n    }\n}\n'), 'Order.total()');
});

test('a comment after some code does not make that code a comment', () => {
  assert.deepEqual(labels('a.ts', "import a from 'a';\nconst LIMIT = 5; // the most\nfunction one() {\n}\nconst B = 2; /* b */\n// Docs.\nfunction two() {\n}\n"), [null, 'one()', null, 'two()']);
  assert.deepEqual(labels('a.py', 'a = 1  # note\ndef one():\n    pass\n'), [null, 'one()']);
  assert.deepEqual(labels('a.ts', `class A {\n  @Input() name: string;\n  one() {\n${LONG}\n  }\n  @Output()\n  two() {\n${LONG}\n  }\n}\n`), ['A', 'A.one()', 'A.two()']);
  assert.deepEqual(labels('a.ts', 'export function f(a: string): void;\nexport function f(a: number): void;\nexport function f(a: any) {\n}\n'), ['f()']);
});

test('Go types, enums and top-level code have names', () => {
  assert.equal(named('a.go', 'package a\n\ntype Cart struct {\n\tx int<<\n}\n'), 'Cart');
  assert.equal(named('a.go', 'package a\n\ntype (\n\tA int\n\tB struct {\n\t\tx int<<\n\t}\n)\n'), 'B');
  assert.equal(named('a.java', 'enum Color {\n  RED;\n  static Color parse(String a) {\n    return RED;<<\n  }\n}\n'), 'Color.parse()');
  assert.deepEqual(labels('a.cs', 'using System;\n\nRun();\n\nvoid Run()\n{\n}\n'), [null, 'Run()']);
});

test('a change names everything it touches, once', () => {
  const file = (code: string) => code.split('\n');
  const added = (lines: readonly string[], from: number, to: number) => lines.map((text, index): DiffLine =>
    (index + 1 >= from && index + 1 <= to ? { kind: 'added', text, newNo: index + 1 } : { kind: 'context', text, newNo: index + 1, oldNo: 1 }));
  const label = (code: string, from: number, to: number) => hunkNamer('a.ts', file(code))(added(file(code), from, to), 0);
  const two = 'function a() {\n  x();\n}\n\nfunction b() {\n  y();\n}\n\nfunction c() {\n}\n';
  assert.equal(label(two, 5, 11), 'b(), c()');
  assert.equal(label(two, 3, 6), 'b()', 'the brace belongs to the function above');
  assert.equal(label('class A {\n  a() {\n  }\n\n  b() {\n  }\n}\n', 1, 7), 'A', 'new as a whole');
  assert.equal(label(Array.from({ length: 5 }, (_, index) => `function f${index}() {\n}`).join('\n'), 1, 10), 'f0(), f1() and 3 more');
});

test('helpers inside a function do not take its name', () => {
  const inside = (code: string) => `function run() {\n${code}\n}\n`;
  assert.equal(named('a.ts', inside('  const pick = () => 1;<<')), 'run()');
  assert.equal(named('a.ts', inside('  function pick() {\n    a();<<\n    b();\n  }')), 'run()');
  const long = `${LONG}\n${LONG}\n`;
  assert.equal(named('a.ts', inside(`${long}  const pick = () => 1;<<`)), 'run()');
  assert.equal(named('a.ts', inside(`${long}  on({\n    click: () => {\n      a();<<\n      b();\n    },\n  });`)), 'run()');
  assert.equal(named('a.ts', inside(`${long}  function pick() {\n    a();<<\n    b();\n  }`)), 'pick()');
  assert.equal(named('a.ts', 'export default {\n  load: () => {\n    a();<<\n  },\n};\n'), 'load()');
});

test('a mistake spoils only the code around it', () => {
  const code = 'const page = `\nfunction fake() {\n}\n`;\n\nfunction one() {\n  a(;\n}\n\nfunction two() {\n}\n';
  assert.deepEqual(labels('a.ts', code), [null, 'one()', 'two()']);
  const python = 'def one():\n    a(\n\ndef two():\n    pass\n'.split('\n');
  assert.equal(outlineOf('a.py', python), null, 'the indentation tells more');
  assert.deepEqual(splitFile('a.py', python).map(({ label }) => label), ['one()', 'two()']);
});

test('code written by a program is not parsed', () => {
  assert.equal(outlineOf('a.js', ['a();'.repeat(1000)]), null);
  assert.equal(outlineOf('a.js', Array.from({ length: 100_000 }, () => 'const a = 1;')), null);
});
