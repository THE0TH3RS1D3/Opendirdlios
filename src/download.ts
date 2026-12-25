import { Platform } from 'react-native';
import { Paths, File, Directory } from 'expo-file-system';
import { parseDirectory, fetchText } from './parse';
import { parseUrlPath, sanitizePathSegment } from './url';
import type { SelItem, DownloadProgressInfo } from './types';

export const isWeb = Platform.OS === 'web';

export async function headSize(url: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const res = await fetch(url, { method: 'HEAD', signal, credentials: 'same-origin' });
    const cl = res.headers.get('content-length');
    if (cl) {
      const n = parseInt(cl, 10);
      if (!isNaN(n) && n >= 0) return n;
    }
  } catch {
    // ignore
  }
  return null;
}

async function runPool<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function collectFiles(
  selected: SelItem[],
  onProgress: (info: { current: string; files: number }) => void,
  signal: AbortSignal,
): Promise<{ url: string; size: number | null }[]> {
  const result: { url: string; size: number | null }[] = [];
  const seen = new Set<string>();
  const MAX = 5000;

  async function crawlDir(dirUrl: string) {
    if (signal.aborted) throw new Error('aborted');
    if (result.length >= MAX) return;
    onProgress({ current: dirUrl, files: result.length });
    let html: string;
    try {
      html = await fetchText(dirUrl, signal);
    } catch {
      return;
    }
    const entries = parseDirectory(html, dirUrl);
    for (const e of entries) {
      if (e.kind === 'file') {
        if (!seen.has(e.url)) {
          seen.add(e.url);
          result.push({ url: e.url, size: e.size });
        }
        if (result.length >= MAX) return;
      }
    }
    for (const e of entries) {
      if (e.kind === 'dir') {
        await crawlDir(e.url);
        if (result.length >= MAX) return;
      }
    }
  }

  for (const item of selected) {
    if (signal.aborted) throw new Error('aborted');
    if (item.kind === 'file') {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        result.push({ url: item.url, size: item.size });
      }
    } else {
      await crawlDir(item.url);
    }
  }

  // HEAD unknown sizes with concurrency
  const unknown = result.filter((r) => r.size == null);
  if (unknown.length > 0) {
    await runPool(unknown, 4, async (f) => {
      if (signal.aborted) throw new Error('aborted');
      const s = await headSize(f.url, signal);
      if (s != null) f.size = s;
      onProgress({ current: f.url, files: result.length });
      return null;
    });
  }

  return result;
}

// lazy import to avoid circular
async function ensureDir(dir: Directory) {
  if (dir.exists) return;
  const parent = dir.parentDirectory;
  if (parent && !parent.exists) await ensureDir(parent);
  try {
    dir.create({ idempotent: true });
  } catch {
    // ignore
  }
}

export async function downloadFilesNative(
  files: { url: string; size: number | null }[],
  onProgress: (info: DownloadProgressInfo) => void,
  signal: AbortSignal,
): Promise<{ savedTo: string; count: number; bytes: number }> {
  const destRoot = new Directory(Paths.document, 'OpenDirDownloads');
  if (!destRoot.exists) {
    try { destRoot.create({ idempotent: true }); } catch {}
  }

  const totalFiles = files.length;
  const totalBytes = files.reduce((a, f) => a + (f.size ?? 0), 0);
  let doneFiles = 0;
  let doneBytes = 0;
  const fileProgress = new Map<string, number>();

  async function downloadOne(f: { url: string; size: number | null }) {
    if (signal.aborted) throw new Error('aborted');
    const { host, segments } = parseUrlPath(f.url);
    const safeHost = sanitizePathSegment(host);
    const safeSegments = segments.map(sanitizePathSegment);
    const fileName = safeSegments[safeSegments.length - 1] || 'file';
    const parentSegments = safeSegments.slice(0, -1);
    const dir = new Directory(destRoot, safeHost, ...parentSegments);
    await ensureDir(dir);
    const destFile = new File(dir, fileName);

    onProgress({
      phase: 'download',
      doneFiles,
      totalFiles,
      doneBytes,
      totalBytes,
      current: f.url,
    });

    await File.downloadFileAsync(f.url, destFile, {
      idempotent: true,
      signal,
      onProgress: (p) => {
        const prev = fileProgress.get(f.url) ?? 0;
        fileProgress.set(f.url, p.bytesWritten);
        // recompute aggregate
        let agg = 0;
        for (const v of fileProgress.values()) agg += v;
        // add completed files' full sizes? We track only current file in map; remove on complete.
        // Simpler: doneBytes = completed full sizes + current file progress
        // We'll handle completion below; here just update current file's contribution via map for in-flight.
        // To avoid double counting, keep map only for in-flight files.
        const currentAgg = agg + doneBytes - (fileProgress.get(f.url) ?? 0) + (fileProgress.get(f.url) ?? 0);
        // Actually: doneBytes already includes completed files fully. In-flight contribution = p.bytesWritten.
        // So total = doneBytes (completed) + p.bytesWritten (this file). Use that.
        onProgress({
          phase: 'download',
          doneFiles,
          totalFiles,
          doneBytes: doneBytes + p.bytesWritten,
          totalBytes,
          current: f.url,
        });
      },
    });

    // completed
    fileProgress.delete(f.url);
    doneFiles += 1;
    doneBytes += f.size ?? 0;
    onProgress({
      phase: 'download',
      doneFiles,
      totalFiles,
      doneBytes,
      totalBytes,
      current: f.url,
    });
  }

  const concurrency = 3;
  // pool
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (true) {
      const idx = i++;
      if (idx >= files.length) break;
      await downloadOne(files[idx]);
    }
  });
  await Promise.all(workers);

  return { savedTo: destRoot.uri, count: doneFiles, bytes: doneBytes };
}

export async function downloadFilesWeb(
  files: { url: string; size: number | null }[],
  onProgress: (info: DownloadProgressInfo) => void,
  signal: AbortSignal,
): Promise<{ savedTo: string; count: number; bytes: number }> {
  const totalFiles = files.length;
  const totalBytes = files.reduce((a, f) => a + (f.size ?? 0), 0);
  let doneFiles = 0;
  let doneBytes = 0;

  for (const f of files) {
    if (signal.aborted) throw new Error('aborted');
    onProgress({ phase: 'download', doneFiles, totalFiles, doneBytes, totalBytes, current: f.url });
    try {
      const res = await fetch(f.url, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const a = document.createElement('a');
      const objUrl = URL.createObjectURL(blob);
      const { segments } = parseUrlPath(f.url);
      const name = segments[segments.length - 1] || 'file';
      a.href = objUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
      doneFiles += 1;
      doneBytes += f.size ?? blob.size;
    } catch (e) {
      // count as attempted but not downloaded
      doneFiles += 1;
    }
    onProgress({ phase: 'download', doneFiles, totalFiles, doneBytes, totalBytes, current: f.url });
    await new Promise((r) => setTimeout(r, 300));
  }

  return { savedTo: 'Downloads (browser)', count: doneFiles, bytes: doneBytes };
}

export async function downloadFiles(
  files: { url: string; size: number | null }[],
  onProgress: (info: DownloadProgressInfo) => void,
  signal: AbortSignal,
): Promise<{ savedTo: string; count: number; bytes: number }> {
  if (isWeb) return downloadFilesWeb(files, onProgress, signal);
  return downloadFilesNative(files, onProgress, signal);
}