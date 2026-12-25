import { resolveUrl, stripQueryHash, originOf, decodeURIComponentSafe } from './url';
import type { Entry } from './types';

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, ' ');
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function parseSizeFromText(text: string, isDir: boolean): number | null {
  if (isDir) return null;
  let t = text;
  t = t.replace(/\d{4}-\d{2}-\d{2}/g, ' ');
  t = t.replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ');
  t = t.replace(/\d{1,2}-[A-Za-z]{3}-\d{4}/g, ' ');
  t = t.replace(/[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}/g, ' ');
  t = t.replace(/\d{1,2}\/[A-Za-z]{3}\/\d{4}/g, ' ');
  t = t.replace(/\d{4}\/\d{2}\/\d{2}/g, ' ');
  const tokens = t.split(/\s+/).filter(Boolean);
  const sizeRe = /^(\d+(?:[.,]\d+)?)\s*([KMGTP]?)(i?B)?$/i;
  let found: string | null = null;
  for (const tok of tokens) {
    if (sizeRe.test(tok)) found = tok;
  }
  if (!found) return null;
  const m = found.match(/^(\d+(?:[.,]\d+)?)\s*([KMGTP]?)(i?B)?$/i)!;
  const num = parseFloat(m[1].replace(',', '.'));
  const unit = (m[2] || '').toUpperCase();
  const mult: Record<string, number> = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 };
  if (!(unit in mult)) return null;
  const val = num * mult[unit];
  if (!isFinite(val)) return null;
  return Math.round(val);
}

export function parseDirectory(html: string, baseUrl: string): Entry[] {
  const baseDir = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const anchorRe = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  const matches: { href: string; start: number; end: number }[] = [];
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    matches.push({ href: m[1] ?? m[2] ?? m[3] ?? '', start: m.index, end: anchorRe.lastIndex });
  }

  const entries: Entry[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const next = matches[i + 1];
    const hrefRaw = cur.href.trim();
    if (!hrefRaw) continue;
    if (hrefRaw.startsWith('#') || /^mailto:/i.test(hrefRaw) || /^javascript:/i.test(hrefRaw)) continue;

    const resolved = resolveUrl(baseDir, hrefRaw);
    const clean = stripQueryHash(resolved);
    if (!clean) continue;
    if (originOf(clean) !== originOf(baseDir)) continue;
    if (!clean.startsWith(baseDir)) continue;
    if (clean === baseDir) continue;

    const isDir = hrefRaw.endsWith('/') || clean.endsWith('/');
    let name = clean.slice(baseDir.length);
    if (name.endsWith('/')) name = name.slice(0, -1);
    name = decodeURIComponentSafe(name);
    // remove any trailing path segments? name should be single segment
    if (name.includes('/')) {
      // nested link; take last segment
      const parts = name.split('/').filter(Boolean);
      name = parts[parts.length - 1] || name;
    }
    if (!name || name === '..' || name === '.') continue;

    const key = clean + (isDir ? '/' : '');
    if (seen.has(key)) continue;
    seen.add(key);

    // tail text between this anchor and next (or row boundary)
    let tail = html.slice(cur.end, next ? next.start : html.length);
    const cutMarkers = ['</tr>', '</li>', '</pre>', '</td>', '\n\n'];
    let cutIdx = tail.length;
    for (const mk of cutMarkers) {
      const idx = tail.indexOf(mk);
      if (idx !== -1 && idx < cutIdx) cutIdx = idx;
    }
    tail = tail.slice(0, cutIdx);
    const text = stripTags(decodeEntities(tail));
    const size = parseSizeFromText(text, isDir);

    const dirSuffix = isDir && !clean.endsWith('/') ? '/' : '';
    entries.push({
      name,
      url: clean + dirSuffix,
      kind: isDir ? 'dir' : 'file',
      size,
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  return entries;
}

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal, credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const ct = res.headers.get('content-type') || '';
  // accept html or text
  const text = await res.text();
  if (!/html|text/i.test(ct) && !/<a\s/i.test(text)) {
    // still try; maybe missing content-type
  }
  return text;
}