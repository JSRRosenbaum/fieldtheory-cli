import { openWebBookmarksDb } from './web-db.js';

const DOMAIN_TO_TOPLEVEL: Record<string, string[]> = {
  gaming: ['Gaming'],
  'web-dev': ['Development', 'Web Dev'],
  devops: ['Development', 'DevOps'],
  software: ['Development', 'Software & Security'],
  security: ['Development', 'Software & Security'],
  art: ['Creative', 'Visual Art'],
  music: ['Creative', 'Music'],
  design: ['Creative', 'Design'],
  hardware: ['Hardware'],
  ai: ['AI & Machine Learning'],
  media: ['Media & Entertainment'],
  business: ['Business & Finance', 'Business'],
  finance: ['Business & Finance', 'Finance'],
  automotive: ['Automotive'],
  philosophy: ['Knowledge', 'Philosophy & Religion'],
  religion: ['Knowledge', 'Philosophy & Religion'],
  spirituality: ['Knowledge', 'Philosophy & Religion'],
  science: ['Knowledge', 'Science & Education'],
  education: ['Knowledge', 'Science & Education'],
  history: ['Knowledge', 'History & Literature'],
  literature: ['Knowledge', 'History & Literature'],
  fiction: ['Knowledge', 'History & Literature'],
  home: ['Lifestyle', 'Home & Family'],
  parenting: ['Lifestyle', 'Home & Family'],
  health: ['Lifestyle', 'Health & Fitness'],
  food: ['Lifestyle', 'Hobbies & Other'],
  travel: ['Lifestyle', 'Hobbies & Other'],
  fashion: ['Lifestyle', 'Hobbies & Other'],
  hobbies: ['Lifestyle', 'Hobbies & Other'],
  hobby: ['Lifestyle', 'Hobbies & Other'],
  'self-improvement': ['Lifestyle', 'Hobbies & Other'],
  politics: ['Knowledge'],
  crypto: ['Business & Finance', 'Finance'],
  privacy: ['Development', 'Software & Security'],
  space: ['Knowledge', 'Science & Education'],
  psychology: ['Knowledge'],
  networking: ['Development', 'DevOps'],
  mobile: ['Development'],
  productivity: ['Lifestyle', 'Hobbies & Other'],
  shopping: ['Lifestyle'],
  adult: ['Archive', 'Other'],
  humor: ['Lifestyle', 'Hobbies & Other'],
  social: ['Lifestyle'],
  astrology: ['Knowledge'],
  defense: ['Knowledge'],
  law: ['Knowledge'],
  logistics: ['Business & Finance'],
  android: ['Development'],
};

const CATEGORY_SUBFOLDER: Record<string, string> = {
  discussion: 'Communities & Forums',
  entertainment: 'Entertainment',
  tool: 'Tools',
  product: 'Products',
  service: 'Services',
  reference: 'Reference',
  article: 'Articles',
  tutorial: 'Tutorials & Guides',
  video: 'Video',
  personal: 'Personal',
  research: 'Research',
  announcement: 'News & Announcements',
  newsletter: 'News & Announcements',
  podcast: 'Media',
  recipe: 'Recipes',
  warez: 'Warez & Piracy',
  piracy: 'Warez & Piracy',
  dead: 'Dead Links',
  'dead-link': 'Dead Links',
  nsfw: 'Other',
};

function resolvePath(category: string | null, domain: string | null): string[] {
  if (category === 'low-value') return ['Archive', 'Low-Value'];
  if (category === 'dead' || category === 'dead-link') return ['Archive', 'Dead Links'];
  if (category === 'warez' || category === 'piracy') return ['Archive', 'Warez & Piracy'];

  const domainPath = domain ? DOMAIN_TO_TOPLEVEL[domain] : undefined;
  const categorySub = category ? CATEGORY_SUBFOLDER[category] : undefined;

  if (domainPath && categorySub) return [...domainPath, categorySub];
  if (domainPath) return domainPath;
  if (categorySub) return ['Unsorted', categorySub];
  return ['Unsorted'];
}

interface BookmarkEntry {
  url: string;
  title: string;
  dateAdded: number;
  folderPath: string[];
}

interface FolderTree {
  bookmarks: BookmarkEntry[];
  children: Map<string, FolderTree>;
}

function newFolder(): FolderTree {
  return { bookmarks: [], children: new Map() };
}

function insertIntoTree(tree: FolderTree, entry: BookmarkEntry): void {
  let node = tree;
  for (const segment of entry.folderPath) {
    if (!node.children.has(segment)) node.children.set(segment, newFolder());
    node = node.children.get(segment)!;
  }
  node.bookmarks.push(entry);
}

function isoToUnix(iso: string | null): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderTree(node: FolderTree, indent: number): string {
  const pad = '    '.repeat(indent);
  const lines: string[] = [];
  const sortedChildren = [...node.children.entries()].sort(([a], [b]) => {
    if (a === 'Archive') return 1;
    if (b === 'Archive') return -1;
    return a.localeCompare(b);
  });

  for (const [name, child] of sortedChildren) {
    lines.push(`${pad}<DT><H3>${escapeHtml(name)}</H3>`);
    lines.push(`${pad}<DL><p>`);
    lines.push(renderTree(child, indent + 1));
    lines.push(`${pad}</DL><p>`);
  }

  const sortedBookmarks = [...node.bookmarks].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  for (const bookmark of sortedBookmarks) {
    const add = bookmark.dateAdded ? ` ADD_DATE="${bookmark.dateAdded}"` : '';
    lines.push(`${pad}<DT><A HREF="${escapeHtml(bookmark.url)}"${add}>${escapeHtml(bookmark.title)}</A>`);
  }

  return lines.join('\n');
}

export interface ExportWebHtmlOptions {
  pruneDead?: boolean;
  pruneLowValue?: boolean;
  pruneDuplicates?: boolean;
  includeWayback?: boolean;
  keepOriginalFolders?: boolean;
}

export function renderWebExportHtmlForTest(entries: Array<{ url: string; title: string; dateAdded?: number; folderPath?: string[] }>): string {
  const tree = newFolder();
  for (const entry of entries) {
    insertIntoTree(tree, {
      url: entry.url,
      title: entry.title,
      dateAdded: entry.dateAdded ?? 0,
      folderPath: entry.folderPath ?? ['Unsorted'],
    });
  }
  const body = renderTree(tree, 1);
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${body}
</DL><p>
`;
}

export async function exportWebHtml(opts: ExportWebHtmlOptions = {}): Promise<{ html: string; count: number }> {
  const db = await openWebBookmarksDb();
  try {
    const where: string[] = [];
    if (opts.pruneDead) where.push("fetched_status NOT IN ('fail','timeout') OR fetched_status IS NULL");
    if (opts.pruneLowValue) where.push("primary_category != 'low-value'");

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const stmt = db.prepare(`
      SELECT url, title, date_added, primary_category, primary_domain,
             folder_path, wayback_url, fetched_status
        FROM bookmarks ${whereClause}
        ORDER BY COALESCE(date_added, last_synced_at)
    `);

    const tree = newFolder();
    let count = 0;
    while (stmt.step()) {
      const row = stmt.getAsObject() as any;
      let url = row.url as string;
      if (opts.includeWayback && row.wayback_url && row.fetched_status === 'wayback') {
        url = row.wayback_url;
      }

      const entry: BookmarkEntry = {
        url,
        title: (row.title as string) || url,
        dateAdded: isoToUnix(row.date_added ?? null),
        folderPath: resolvePath(row.primary_category ?? null, row.primary_domain ?? null),
      };
      insertIntoTree(tree, entry);

      if (opts.keepOriginalFolders && row.folder_path) {
        insertIntoTree(tree, { ...entry, folderPath: ['_Original Folders', ...String(row.folder_path).split('|')] });
      }

      count++;
    }
    stmt.free();

    const body = renderTree(tree, 1);
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${body}
</DL><p>
`;
    return { html, count };
  } finally {
    db.close();
  }
}

export const exportHtml = exportWebHtml;
