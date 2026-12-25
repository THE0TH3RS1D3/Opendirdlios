export type EntryKind = 'dir' | 'file';

export interface Entry {
  name: string;
  url: string;
  kind: EntryKind;
  size: number | null; // bytes if known
  date?: string;
}

export interface SelItem {
  url: string;
  name: string;
  kind: EntryKind;
  size: number | null;
}

export interface SizeCacheEntry {
  bytes: number;
  files: number;
  complete: boolean;
}

export type SizeCache = Record<string, SizeCacheEntry>;

export interface ScanProgress {
  phase: 'scan' | 'head';
  current: string;
  files: number;
  bytes: number;
}

export interface DownloadProgressInfo {
  phase: 'collect' | 'download';
  doneFiles: number;
  totalFiles: number;
  doneBytes: number;
  totalBytes: number;
  current: string;
}