export interface HnSyncOptions {
  username: string;
  cookie?: string;
  firefoxProfileDir?: string;
  skipUpvoted?: boolean;
  skipFavorites?: boolean;
  onProgress?: (msg: string) => void;
}

export interface HnSyncResult {
  favoritesCount: number;
  upvotedCount: number;
  totalStories: number;
  enriched: number;
  failed: number;
  elapsedMs: number;
  note?: string;
}

function extractHnStoryIds(html: string): number[] {
  const ids: number[] = [];
  const re = /class="athing submission" id="(\d+)"/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(html)) !== null) {
    ids.push(Number(match[1]));
  }

  return ids;
}

function extractHnHost(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

export function extractHnStoryIdsForTest(html: string): number[] {
  return extractHnStoryIds(html);
}

export function extractHnHostForTest(url: string): string {
  return extractHnHost(url);
}
