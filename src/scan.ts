import { parseDirectory, fetchListingHtml } from './parse';
import { headSize } from './download';
import type { SizeCache, ScanProgress } from './types';

export const MAX_SCAN_PAGES = 2000;

export async function scanFolderSize(
  dirUrl: string,
  cache: SizeCache,
  onProgress: (info: ScanProgress) => void,
  signal: AbortSignal,
  counters: { pages: number; files: number; bytes: number; capped: boolean },
): Promise<number> {
  if (signal.aborted) throw new Error('aborted');
  if (cache[dirUrl]?.complete) return cache[dirUrl].bytes;

  if (counters.pages >= MAX_SCAN_PAGES) {
    counters.capped = true;
    return 0;
  }
  counters.pages++;

  onProgress({ phase: 'scan', current: dirUrl, files: counters.files, bytes: counters.bytes });

  let html: string;
  try {
    html = await fetchListingHtml(dirUrl, signal);
  } catch {
    cache[dirUrl] = { bytes: 0, files: 0, complete: true };
    return 0;
  }

  const entries = parseDirectory(html, dirUrl);
  let total = 0;
  let fileCount = 0;

  // files: use known size or HEAD
  const files = entries.filter((e) => e.kind === 'file');
  for (const f of files) {
    if (signal.aborted) throw new Error('aborted');
    let sz = f.size;
    if (sz == null) {
      sz = await headSize(f.url, signal);
      if (sz != null) f.size = sz;
    }
    const add = sz ?? 0;
    total += add;
    fileCount += 1;
    counters.files += 1;
    counters.bytes += add;
    onProgress({ phase: 'head', current: f.url, files: counters.files, bytes: counters.bytes });
  }

  // dirs: recurse
  const dirs = entries.filter((e) => e.kind === 'dir');
  for (const d of dirs) {
    if (signal.aborted) throw new Error('aborted');
    const sub = await scanFolderSize(d.url, cache, onProgress, signal, counters);
    total += sub;
  }

  cache[dirUrl] = { bytes: total, files: fileCount + dirs.length, complete: true };
  return total;
}

export async function scanSelectedSizes(
  selected: { url: string; kind: string; size: number | null }[],
  cache: SizeCache,
  onProgress: (info: ScanProgress) => void,
  signal: AbortSignal,
): Promise<{ total: number; capped: boolean }> {
  const counters = { pages: 0, files: 0, bytes: 0, capped: false };
  let total = 0;
  for (const item of selected) {
    if (signal.aborted) throw new Error('aborted');
    if (item.kind === 'file') {
      let sz = item.size;
      if (sz == null) {
        sz = await headSize(item.url, signal);
        if (sz != null) item.size = sz;
      }
      total += sz ?? 0;
      counters.files += 1;
      counters.bytes += sz ?? 0;
      onProgress({ phase: 'head', current: item.url, files: counters.files, bytes: counters.bytes });
    } else {
      const sub = await scanFolderSize(item.url, cache, onProgress, signal, counters);
      total += sub;
    }
  }
  return { total, capped: counters.capped };
}