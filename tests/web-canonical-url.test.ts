import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalUrl, extractHost, urlHash } from '../src/web-canonical-url.js';

test('canonicalUrl normalizes host, strips tracking params, fragments, and trailing slash', () => {
  assert.equal(
    canonicalUrl('HTTPS://WWW.Example.com:443/path/?utm_source=x&id=1#section'),
    'https://example.com/path?id=1'
  );
});

test('extractHost strips www when appropriate', () => {
  assert.equal(extractHost('https://www.example.com/posts/1'), 'example.com');
  assert.equal(extractHost('https://subdomain.example.com/posts/1'), 'subdomain.example.com');
  assert.equal(extractHost('not a url'), '');
});

test('urlHash is stable for canonicalized equivalent URLs', () => {
  const a = canonicalUrl('https://example.com/page/?utm_medium=email');
  const b = canonicalUrl('https://www.example.com/page');
  assert.equal(a, 'https://example.com/page');
  assert.equal(a, b);
  assert.equal(urlHash(a), urlHash(b));
  assert.equal(urlHash(a).length, 16);
});

test('canonicalUrl keeps allowlisted meaningful fragments', () => {
  assert.equal(
    canonicalUrl('https://developer.mozilla.org/en-US/docs/Web/JavaScript#Examples'),
    'https://developer.mozilla.org/en-US/docs/Web/JavaScript#Examples'
  );
});
