import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractHnHostForTest,
  extractHnStoryIdsForTest,
  mergeHnStorySourcesForTest,
} from '../src/hn-sync.js';

test('extractHnStoryIdsForTest extracts submission ids from HN HTML', () => {
  const html = '<tr class="athing submission" id="123"></tr><tr class="athing submission" id="456"></tr>';
  assert.deepEqual(extractHnStoryIdsForTest(html), [123, 456]);
});

test('extractHnStoryIdsForTest ignores non-submission rows', () => {
  const html = '<tr class="athing" id="123"></tr><tr class="athing submission" id="456"></tr>';
  assert.deepEqual(extractHnStoryIdsForTest(html), [456]);
});

test('extractHnHostForTest strips www prefix', () => {
  assert.equal(extractHnHostForTest('https://www.example.com/post'), 'example.com');
});

test('extractHnHostForTest returns empty string for invalid urls', () => {
  assert.equal(extractHnHostForTest('not a url'), '');
});

test('mergeHnStorySourcesForTest marks duplicates as both while preserving unique ids', () => {
  assert.deepEqual(mergeHnStorySourcesForTest([101, 202], [101, 303]), [
    [101, 'both'],
    [202, 'favorites'],
    [303, 'upvoted'],
  ]);
});
