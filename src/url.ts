export function originOf(url: string): string {
  const m = url.match(/^([a-z][a-z0-9+.-]*):\/\/([^/]+)/i);
  return m ? m[1].toLowerCase() + '://' + m[2].toLowerCase() : '';
}

export function normalizeDirUrl(input: string): string {
  let u = input.trim();
  if (!u) return u;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  // strip query/hash
  u = u.split('#')[0].split('?')[0];
  if (!u.endsWith('/')) u += '/';
  return u;
}

export function resolveUrl(base: string, href: string): string {
  href = (href || '').trim();
  if (!href) return base;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  if (href.startsWith('//')) {
    const proto = base.split(':')[0] || 'https';
    return proto + ':' + href;
  }
  if (href.startsWith('/')) {
    const origin = originOf(base);
    return origin + href;
  }
  const dir = base.endsWith('/') ? base : base + '/';
  // remove query/hash from href tail already handled by caller ideally
  return dir + href;
}

export function stripQueryHash(u: string): string {
  return u.split('#')[0].split('?')[0];
}

export function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return (i === 0 ? val.toFixed(0) : val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)) + ' ' + units[i];
}

export function parseUrlPath(url: string): { host: string; segments: string[] } {
  const m = url.match(/^https?:\/\/([^/]+)(\/.*)?$/i);
  const host = m?.[1] ?? 'unknown';
  const path = m?.[2] ?? '/';
  const segments = path.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  return { host, segments };
}

export function sanitizePathSegment(s: string): string {
  return s.replace(/[\\/:*?"<>|]/g, '_');
}