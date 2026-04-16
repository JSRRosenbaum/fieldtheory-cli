import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRedditCookieHeader, normalizeRedditCookieOption, parseRedditSavedListing, syncReddit } from '../src/reddit-sync.js';

test('normalizeRedditCookieOption accepts raw token_v2 and expands it to a cookie header', () => {
  assert.equal(normalizeRedditCookieOption('abc123'), 'token_v2=abc123');
});

test('normalizeRedditCookieOption preserves a caller-provided full cookie header', () => {
  assert.equal(
    normalizeRedditCookieOption('token_v2=abc123; reddit_session=xyz; loid=loidv'),
    'token_v2=abc123; reddit_session=xyz; loid=loidv',
  );
});

test('syncReddit error text explains cookie-vs-Firefox auth and profile override', async () => {
  await assert.rejects(
    async () => {
      await syncReddit({ firefoxProfileDir: '/tmp/ft-missing-firefox-profile-for-reddit' });
    },
    /--cookie <full-cookie-header>[\s\S]*--firefox-profile-dir <path>/i,
  );
});

test('buildRedditCookieHeader includes the important reddit cookies in stable order', () => {
  const header = buildRedditCookieHeader([
    { name: 'loid', value: 'loidv' },
    { name: 'token_v2', value: 'tokv' },
    { name: 'reddit_session', value: 'sessjwt' },
    { name: 'over18', value: 'true' },
    { name: 'session_tracker', value: 'sessv' },
    { name: 'csv', value: '2' },
  ]);

  assert.equal(header, 'token_v2=tokv; reddit_session=sessjwt; loid=loidv; session_tracker=sessv; csv=2; over18=true');
});

test('parseRedditSavedListing converts reddit saved posts and comments into local records', () => {
  const syncedAt = '2026-04-12T05:10:00.000Z';
  const parsed = parseRedditSavedListing(JSON.stringify({
    data: {
      after: 't3_after123',
      children: [
        {
          kind: 't3',
          data: {
            id: 'abc123',
            permalink: '/r/programming/comments/abc123/example_post/',
            url: 'https://example.com/post',
            title: 'Example Post',
            selftext: 'hello world',
            author: 'alice',
            subreddit: 'programming',
            score: 42,
            created_utc: 1775970000,
          },
        },
        {
          kind: 't1',
          data: {
            id: 'def456',
            permalink: '/r/programming/comments/abc123/example_post/def456/',
            link_permalink: '/r/programming/comments/abc123/example_post/',
            link_title: 'Example Post',
            body: 'comment body',
            author: 'bob',
            subreddit: 'programming',
            score: 7,
            created_utc: 1775970060,
          },
        },
      ],
    },
  }), syncedAt);

  assert.equal(parsed.after, 't3_after123');
  assert.equal(parsed.records.length, 2);

  assert.deepEqual(parsed.records[0], {
    id: 't3_abc123',
    kind: 'post',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    url: 'https://example.com/post',
    title: 'Example Post',
    text: 'hello world',
    author: 'alice',
    subreddit: 'programming',
    score: 42,
    savedAt: '2026-04-12T05:00:00.000Z',
    host: 'example.com',
    fetchedText: null,
    fetchedStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: syncedAt,
  });

  assert.deepEqual(parsed.records[1], {
    id: 't1_def456',
    kind: 'comment',
    permalink: 'https://www.reddit.com/r/programming/comments/abc123/example_post/def456/',
    url: 'https://www.reddit.com/r/programming/comments/abc123/example_post/',
    title: 'Example Post',
    text: 'comment body',
    author: 'bob',
    subreddit: 'programming',
    score: 7,
    savedAt: '2026-04-12T05:01:00.000Z',
    host: 'reddit.com',
    fetchedText: null,
    fetchedStatus: null,
    categories: null,
    primaryCategory: null,
    domains: null,
    primaryDomain: null,
    lastSyncedAt: syncedAt,
  });
});
