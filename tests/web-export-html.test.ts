import test from 'node:test';
import assert from 'node:assert/strict';
import { renderWebExportHtmlForTest } from '../src/web-export-html.js';

test('renderWebExportHtmlForTest produces Netscape bookmark wrapper and nested folders', () => {
  const html = renderWebExportHtmlForTest([
    {
      url: 'https://example.com/post',
      title: 'Example Post',
      dateAdded: 1712880000,
      folderPath: ['Development', 'Articles'],
    },
  ]);

  assert.match(html, /<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
  assert.match(html, /<H1>Bookmarks<\/H1>/);
  assert.match(html, /<H3>Development<\/H3>/);
  assert.match(html, /<H3>Articles<\/H3>/);
  assert.match(html, /<A HREF="https:\/\/example.com\/post" ADD_DATE="1712880000">Example Post<\/A>/);
});
