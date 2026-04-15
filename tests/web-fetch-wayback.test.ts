import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWaybackTimestampForTest } from '../src/web-fetch-wayback.js';

test('parseWaybackTimestampForTest parses Wayback timestamps into UTC dates', () => {
  const parsed = parseWaybackTimestampForTest('20210412030405');
  assert.ok(parsed instanceof Date);
  assert.equal(parsed?.toISOString(), '2021-04-12T03:04:05.000Z');
  assert.equal(parseWaybackTimestampForTest('bad-timestamp'), null);
});
