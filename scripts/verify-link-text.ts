/**
 * Links in plain text (src/lib/link-text.ts), without a browser:
 * - `[text](https://...)` is a link labelled text; a bare address gets its
 *   short label; only http and https link.
 * - A url keeps its own balanced brackets (Wikipedia style).
 * - A label holding ']' or '[' is not a link label; the address in it still
 *   links, its wrapping brackets dropped as for any bare address.
 * - previewText shows labels only, for cards, notices, emails and chat.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-link-text.ts
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { previewText, textLinks } from '../src/lib/link-text';
import { LinkedText } from '../src/components/ui/LinkedText';

let passed = 0;
const failures: string[] = [];
function check(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) passed++;
  else failures.push(`${label}\n    got:  ${JSON.stringify(actual)}\n    want: ${JSON.stringify(expected)}`);
}

check('a bracket link is labelled with its text',
  textLinks('See [the brief](https://docs.google.com/document/d/abc123/edit) today'),
  [{ text: 'See ' }, { url: 'https://docs.google.com/document/d/abc123/edit', label: 'the brief' }, { text: ' today' }]);

check('a bare address gets its short label',
  textLinks('Recording: https://www.loom.com/share/4f1c9e2a7b3d4e5f8a9b0c1d2e3f4a5b'),
  [{ text: 'Recording: ' }, { url: 'https://www.loom.com/share/4f1c9e2a7b3d4e5f8a9b0c1d2e3f4a5b', label: 'loom.com' }]);

check('a url keeps its own balanced brackets',
  textLinks('[Rule](https://en.wikipedia.org/wiki/Pareto_(economics)) applies'),
  [{ url: 'https://en.wikipedia.org/wiki/Pareto_(economics)', label: 'Rule' }, { text: ' applies' }]);

check('a label holding ] is not a label; the address still links',
  textLinks('[size 10] pack](https://acme.com/sku)'),
  [{ text: '[size 10] pack]' }, { url: 'https://acme.com/sku', label: 'acme.com/sku' }]);

check('text in brackets before a real link stays text',
  textLinks('[draft] see [spec](https://acme.com/spec)'),
  [{ text: '[draft] see ' }, { url: 'https://acme.com/spec', label: 'spec' }]);

check('another scheme is never a link',
  textLinks('[click](javascript:alert(1)) and [mail](mailto:a@b.co) and ftp://files.acme.com/x'),
  [{ text: '[click](javascript:alert(1)) and [mail](mailto:a@b.co) and ftp://files.acme.com/x' }]);

check('a url with a space is not a bracket link',
  textLinks('[a](https://acme.com/a b)'),
  [{ text: '[a](' }, { url: 'https://acme.com/a', label: 'acme.com/a' }, { text: ' b)' }]);

check('an empty label is not a link label',
  textLinks('[](https://acme.com)'),
  [{ text: '[]' }, { url: 'https://acme.com', label: 'acme.com' }]);

check('two links on two lines',
  textLinks('From Asana: [Open in Asana](https://app.asana.com/0/1/2)\nAlso https://acme.com/pricing'),
  [{ text: 'From Asana: ' }, { url: 'https://app.asana.com/0/1/2', label: 'Open in Asana' }, { text: '\nAlso ' }, { url: 'https://acme.com/pricing', label: 'acme.com/pricing' }]);

check('plain text is one part', textLinks('No links here.'), [{ text: 'No links here.' }]);

check('previewText shows labels only',
  previewText('Read [the brief](https://docs.google.com/document/d/abc/edit), then https://www.loom.com/share/4f1c9e2a7b3d4e5f8a9b0c1d2e3f4a5b.'),
  'Read the brief, then loom.com.');
check('previewText keeps empty values', [previewText(null), previewText('')], [null, '']);

// A link mid-sentence wraps with the text: its tooltip trigger is an inline span, never a flex or block box.
const html = renderToStaticMarkup(createElement(LinkedText, { text: 'Read [a rather long label for the brief](https://acme.com/brief) today' }));
const trigger = /<(\w+) class="([^"]*)"[^>]*><a href="https:\/\/acme.com\/brief"/.exec(html);
check('LinkedText: each link sits in an inline span, so a long label wraps with the sentence',
  [trigger?.[1], trigger?.[2].split(/\s+/).includes('inline'), /inline-flex|<div/.test(html)], ['span', true, false]);

if (failures.length) {
  console.error(`link text: ${failures.length} failed, ${passed} passed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(`link text: all ${passed} checks passed`);
