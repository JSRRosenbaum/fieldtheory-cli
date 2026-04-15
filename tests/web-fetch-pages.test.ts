import test from 'node:test';
import assert from 'node:assert/strict';
import { extractWebContentForTest } from '../src/web-fetch-pages.js';

test('extractWebContentForTest keeps meaningful heading and paragraph text while dropping nav noise', () => {
  const extracted = extractWebContentForTest([
    '# Example Page',
    '[Home](https://example.com)',
    'Menu',
    '',
    '## Deep Dive',
    '',
    'This is a long paragraph about distributed systems and queue design.',
    'Another helpful sentence with punctuation.',
  ].join('\n'));

  assert.equal(extracted.title, 'Example Page');
  assert.match(extracted.text, /Deep Dive/);
  assert.match(extracted.text, /distributed systems/);
  assert.doesNotMatch(extracted.text, /^Menu$/m);
  assert.ok(extracted.bytes > 0);
});
