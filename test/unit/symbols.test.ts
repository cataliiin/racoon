import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitNewFile } from '../../src/core/symbols.ts';

const LONG = Array.from({ length: 40 }, () => '    go();').join('\n');

/** The names of the sections, after checking that they cover the file without a gap. */
function sections(path: string, code: string): (string | null)[] {
  const lines = code.split('\n');
  const segments = splitNewFile(path, lines);
  assert.deepEqual(segments.flatMap(({ start, end }) => lines.slice(start, end)), lines);
  assert.ok(segments.every(({ start, end }) => end > start));
  return segments.map(({ label }) => label);
}

test('C#: a namespace is only a wrapper, and braces may have their own line', () => {
  const methods = `    public class Cart\n    {\n        public int Total()\n        {\n${LONG.replaceAll('    go', '            go')}\n        }\n\n        [HttpGet]\n        public void Save()\n        {\n${LONG.replaceAll('    go', '            go')}\n        }\n    }`;
  assert.deepEqual(sections('a.cs', `using System;\n\nnamespace Shop\n{\n${methods}\n}\n`), [null, 'Cart.Total()', 'Cart.Save()']);
  assert.deepEqual(sections('a.cs', 'namespace Shop\n{\n    class A\n    {\n    }\n\n    class B\n    {\n    }\n}\n'), ['A', 'B']);
  assert.deepEqual(sections('a.cs', 'using System;\n\nnamespace Shop;\n\npublic class Cart\n{\n}\n'), [null, 'Cart']);
});

test('C++: methods outside their class, and templates', () => {
  assert.deepEqual(
    sections('a.cpp', '#include <a>\n\nint Cart::total() const\n{\n    return 1;\n}\n\nCart::Cart(int a) : a_(a) {\n}\n\ntemplate <typename T>\nT add(T a) {\n    return a;\n}\n'),
    [null, 'Cart::total()', 'Cart::Cart()', 'add()'],
  );
});

test('tests are named by what they say, and a long group is split', () => {
  assert.deepEqual(sections('a.test.ts', "import a from 'a';\n\ndescribe('cart', () => {\n  it('adds', () => {});\n});\n\ntest.skip('b', async () => {\n});\n"), [null, "describe('cart')", "test('b')"]);
  assert.deepEqual(
    sections('a.test.ts', `describe('cart', () => {\n  beforeEach(reset);\n\n  it('adds', () => {\n${LONG}\n  });\n\n  it.each([1, 2])('takes %s', (n) => {\n${LONG}\n  });\n});\n`),
    ["describe('cart')", "it('adds')", "it('takes %s')"],
  );
});

test('components wrapped in a call have a name, other values do not', () => {
  assert.deepEqual(
    sections('a.tsx', "import a from 'a';\n\nexport const Card = React.memo<Props>(({ a }) => {\n  const rows = items.map((x) => {\n    return x;\n  });\n});\n\nconst LIMIT = compute(() => {\n});\n\nexport const Field = forwardRef<A, B>(\n  (props, ref) => null,\n);\n"),
    [null, 'Card()', null, 'Field()'],
  );
});

test('Ruby and Lua: the end stays with its function', () => {
  assert.deepEqual(sections('a.rb', "require 'x'\n\ndef load(a)\n  a\nrescue\n  b\nend\n\nclass Cart\n  def total\n  end\nend\n"), [null, 'load()', 'Cart']);
  assert.deepEqual(sections('a.lua', 'local x = 1\n\nfunction load(a)\n  return a\nend\n\nlocal function save(b)\nend\n'), [null, 'load()', 'save()']);
});

test('Vue: the script, the template and the styles are apart', () => {
  assert.deepEqual(
    sections('a.vue', '<script setup>\nfunction load() {\n  a();\n}\n</script>\n\n<template>\n  <div/>\n</template>\n\n<style scoped>\n.a { b: c }\n</style>\n'),
    ['<script>', 'load()', '<template>', '<style>'],
  );
});

test('Markdown is split at its headings, not at what looks like one', () => {
  const page = '---\n# settings\n---\n\n# Title\n\nIntro\n\n## Use `it` [now](x)\n\n````sh\n# comment\n```\n# comment\n````\n\n### Small\n\n## Long\n';
  assert.deepEqual(sections('a.md', page), ['Title', 'Use it now', 'Long']);
  const chapter = (name: string) => `### ${name}\n${'text\n'.repeat(40)}`;
  assert.deepEqual(sections('a.md', `# T\n## Long\n${chapter('A')}${chapter('B')}`), ['T', 'Long', 'A', 'B']);
  assert.deepEqual(sections('a.md', 'text\n\n# One\n'), [null, 'One']);
  assert.deepEqual(sections('a.md', 'only text\n'), [null]);
});
