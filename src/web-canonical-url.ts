import { createHash } from 'node:crypto';

const TRACKING_PARAMS = new Set<string>([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'utm_name', 'utm_brand', 'utm_social',
  'gclid', 'gclsrc', 'dclid', 'fbclid', 'msclkid', 'yclid',
  'mc_cid', 'mc_eid',
  's', 't', 'ref_src', 'ref_url',
  'feature', 'ab_channel', 'pp',
  'r', 'utm_referrer',
  '$deep_link', '$3p',
  'igshid', 'share_id', 'share', 'src', 'source', 'spm', 'cmpid',
]);

const HOSTS_WITH_MEANINGFUL_FRAGMENTS = new Set<string>([
  'docs.google.com',
  'developer.mozilla.org',
]);

function normalizeHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('www.') ? lower.slice(4) : lower;
}

export function canonicalUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return input.trim();
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return url.toString();
  }

  url.protocol = url.protocol.toLowerCase();
  url.hostname = normalizeHost(url.hostname);

  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }

  const kept: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (!TRACKING_PARAMS.has(key.toLowerCase())) {
      kept.push([key, value]);
    }
  }

  url.search = '';
  for (const [key, value] of kept) {
    url.searchParams.append(key, value);
  }

  if (!HOSTS_WITH_MEANINGFUL_FRAGMENTS.has(url.hostname)) {
    url.hash = '';
  }

  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }

  return url.toString();
}

export function urlHash(canonical: string): string {
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function extractHost(input: string): string {
  try {
    return normalizeHost(new URL(input).hostname);
  } catch {
    return '';
  }
}
