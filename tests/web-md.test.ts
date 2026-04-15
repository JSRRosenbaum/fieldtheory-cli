import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebMdForTest } from '../src/web-md-export.js';

test('buildWebMdForTest emits frontmatter, heading, and cleaned fetched text body', () => {
  const md = buildWebMdForTest({
    id: 'abc123',
    url: 'https://github.com/example/repo',
    host: 'github.com',
    title: 'Repo Title',
    source: 'chrome',
    folder_path: 'Bookmarks Bar|Dev',
    date_added: '2026-04-12T00:00:00.000Z',
    fetched_title: 'Navigation Menu',
    fetched_text: 'Navigation Menu\nToggle navigation\n\n# Real Heading\n\nThis is the useful body copy that should remain after cleaning.',
    primary_category: 'tool',
    primary_domain: 'web-dev',
    wayback_url: null,
    last_synced_at: '2026-04-12T00:00:00.000Z',
  });

  assert.match(md, /^---/);
  assert.match(md, /source: web_bookmark/);
  assert.match(md, /# Repo Title/);
  assert.match(md, /\*\*URL:\*\* https:\/\/github.com\/example\/repo/);
  assert.match(md, /Real Heading/);
  assert.match(md, /useful body copy/);
  assert.doesNotMatch(md, /Navigation Menu/);
});
