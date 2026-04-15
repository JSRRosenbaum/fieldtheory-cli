import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWebSimplifyReportForTest, type SimplifyReport } from '../src/web-simplify.js';

const REPORT: SimplifyReport = {
  deadLinks: [
    {
      id: '1',
      url: 'https://dead.example.com',
      title: 'Dead Link',
      host: 'dead.example.com',
      folderPath: 'Bookmarks Bar|Dead',
      waybackStatus: 'no_snapshot',
    },
  ],
  duplicates: [
    {
      canonicalUrl: 'https://example.com/post',
      title: 'Duplicate Post',
      host: 'example.com',
      folders: ['Bookmarks Bar|Dev', 'Bookmarks Menu|Research'],
      count: 2,
    },
  ],
  lowValue: [
    {
      id: '2',
      url: 'https://login.example.com',
      title: 'Sign In',
      host: 'login.example.com',
      reason: 'login_page',
    },
  ],
  orphanHosts: [
    {
      host: 'orphan.example.com',
      url: 'https://orphan.example.com',
      title: 'Only Bookmark',
      dateAdded: '2021-01-01T00:00:00.000Z',
    },
  ],
  heatmap: [
    {
      category: 'article',
      domain: 'devops',
      count: 5,
    },
  ],
  proposedTaxonomy: 'Bookmarks\n└── Development',
};

test('formatWebSimplifyReportForTest emits key simplify sections', () => {
  const output = formatWebSimplifyReportForTest(REPORT);
  assert.match(output, /ft web simplify/);
  assert.match(output, /DEAD LINKS/);
  assert.match(output, /DUPLICATES/);
  assert.match(output, /LOW-VALUE BOOKMARKS/);
  assert.match(output, /ORPHAN HOSTS/);
  assert.match(output, /CATEGORY × DOMAIN HEATMAP/);
  assert.match(output, /PROPOSED FOLDER STRUCTURE/);
});
