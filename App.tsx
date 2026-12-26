import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  Pressable,
  ScrollView,
  ActivityIndicator,
  SafeAreaView,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { addNetworkStateListener } from 'expo-network';
import { parseDirectory, fetchListingHtml } from './src/parse';
import { normalizeDirUrl } from './src/url';
import { formatBytes } from './src/url';
import type { Entry, SelItem, SizeCache, ScanProgress, DownloadProgressInfo } from './src/types';
import { scanSelectedSizes } from './src/scan';
import { collectFiles, downloadFiles, isWeb, deletePartialFile } from './src/download';

const MAX_RECENT = 8;

type DlState = 'idle' | 'running' | 'paused' | 'done' | 'cancelled' | 'error';

export default function App() {
  const [view, setView] = useState<'home' | 'browser'>('home');
  const [urlInput, setUrlInput] = useState('');
  const [currentUrl, setCurrentUrl] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedMeta, setSelectedMeta] = useState<Record<string, SelItem>>({});
  const [sizeCache, setSizeCache] = useState<SizeCache>({});
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [scanCapped, setScanCapped] = useState(false);

  // Download state
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [downloadResult, setDownloadResult] = useState<string | null>(null);
  const [dlState, setDlState] = useState<DlState>('idle');
  const [dlFiles, setDlFiles] = useState<{ url: string; size: number | null }[]>([]);
  const [dlRemaining, setDlRemaining] = useState<{ url: string; size: number | null }[]>([]);

  const [showOverview, setShowOverview] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);

  const scanAbort = useRef<AbortController | null>(null);
  const downloadAbort = useRef<AbortController | null>(null);
  const pauseRequested = useRef(false);
  const cancelRequested = useRef(false);
  const dlDoneFiles = useRef(0);
  const baseDoneFiles = useRef(0);
  const baseDoneBytes = useRef(0);
  const totalBytesAll = useRef(0);
  const dlFilesRef = useRef<{ url: string; size: number | null }[]>([]);

  // Network listener: auto-pause on connection loss
  useEffect(() => {
    const sub = addNetworkStateListener((state) => {
      const connected = !!state.isConnected && (state.isInternetReachable ?? true);
      if (!connected && downloadAbort.current && !pauseRequested.current && !cancelRequested.current) {
        pauseRequested.current = true;
        try { downloadAbort.current.abort(); } catch {}
      }
    });
    return () => sub.remove();
  }, []);

  const mergeMeta = useCallback((list: Entry[]) => {
    setSelectedMeta((prev) => {
      const next = { ...prev };
      for (const e of list) {
        if (!next[e.url]) {
          next[e.url] = { url: e.url, name: e.name, kind: e.kind, size: e.size };
        } else {
          if (next[e.url].size == null && e.size != null) next[e.url].size = e.size;
        }
      }
      return next;
    });
  }, []);

  const loadDirectory = useCallback(async (rawUrl: string) => {
    const url = normalizeDirUrl(rawUrl);
    if (!url) return;
    setLoading(true);
    setError(null);
    setEntries([]);
    try {
      const html = await fetchListingHtml(url);
      const parsed = parseDirectory(html, url);
      if (parsed.length === 0) {
        setError('No files or folders found. Is this an open directory?');
      }
      setEntries(parsed);
      setCurrentUrl(url);
      mergeMeta(parsed);
      setView('browser');
      setRecent((prev) => {
        const filtered = prev.filter((u) => u !== url);
        return [url, ...filtered].slice(0, MAX_RECENT);
      });
    } catch (e: any) {
      setError(e?.message || 'Failed to load directory.');
    } finally {
      setLoading(false);
    }
  }, [mergeMeta]);

  const goUp = useCallback(() => {
    try {
      const u = new URL(currentUrl);
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length <= 1) {
        u.pathname = '/';
        loadDirectory(u.toString());
        return;
      }
      parts.pop();
      u.pathname = '/' + parts.join('/') + '/';
      loadDirectory(u.toString());
    } catch {
      const trimmed = currentUrl.replace(/\/$/, '');
      const idx = trimmed.lastIndexOf('/');
      if (idx > 8) loadDirectory(trimmed.slice(0, idx + 1));
    }
  }, [currentUrl, loadDirectory]);

  const toggleSelect = useCallback((url: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of entries) next.add(e.url);
      return next;
    });
    mergeMeta(entries);
  }, [entries, mergeMeta]);

  const selectNone = useCallback(() => {
    setSelected(new Set());
  }, []);

  const invertSelection = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of entries) {
        if (next.has(e.url)) next.delete(e.url);
        else next.add(e.url);
      }
      return next;
    });
    mergeMeta(entries);
  }, [entries, mergeMeta]);

  const effectiveSelectedList = useCallback((): SelItem[] => {
    const urls = Array.from(selected);
    const folderUrls = urls.filter((u) => u.endsWith('/'));
    const result: SelItem[] = [];
    for (const u of urls) {
      const isDescendant = folderUrls.some((f) => f !== u && u.startsWith(f));
      if (isDescendant) continue;
      const meta = selectedMeta[u];
      if (meta) result.push(meta);
      else result.push({ url: u, name: u.split('/').filter(Boolean).pop() || u, kind: u.endsWith('/') ? 'dir' : 'file', size: null });
    }
    return result;
  }, [selected, selectedMeta]);

  const selectedCount = selected.size;
  const effective = effectiveSelectedList();
  const effectiveBytesKnown = effective.reduce((a, s) => a + (s.size ?? 0), 0);
  const hasUnknown = effective.some((s) => s.size == null);

  const startScan = useCallback(async () => {
    if (scanning) return;
    const eff = effectiveSelectedList();
    if (eff.length === 0) {
      Alert.alert('Nothing selected', 'Select at least one item first.');
      return;
    }
    setScanning(true);
    setScanCapped(false);
    setScanProgress({ phase: 'scan', current: '', files: 0, bytes: 0 });
    const ac = new AbortController();
    scanAbort.current = ac;
    try {
      const { total, capped } = await scanSelectedSizes(
        eff,
        sizeCache,
        (info) => setScanProgress(info),
        ac.signal,
      );
      setSelectedMeta((prev) => {
        const next = { ...prev };
        for (const s of eff) {
          const size = s.kind === 'dir' ? (sizeCache[s.url]?.bytes ?? s.size) : s.size;
          next[s.url] = { ...(next[s.url] || s), url: s.url, name: s.name, kind: s.kind, size };
        }
        return next;
      });
      setSizeCache({ ...sizeCache });
      setScanCapped(capped);
    } catch (e: any) {
      if (e?.message !== 'aborted') Alert.alert('Scan failed', e?.message || 'Unknown error');
    } finally {
      setScanning(false);
      scanAbort.current = null;
    }
  }, [effectiveSelectedList, sizeCache]);

  const cancelScan = useCallback(() => {
    scanAbort.current?.abort();
  }, []);

  // ---------- Download orchestration ----------
  const runBatch = useCallback(async (filesToRun: { url: string; size: number | null }[], ac: AbortController) => {
    const batchTotalBytes = filesToRun.reduce((a, f) => a + (f.size ?? 0), 0);
    const baseBytes = totalBytesAll.current - batchTotalBytes;
    baseDoneFiles.current = dlFilesRef.current.length - filesToRun.length;
    baseDoneBytes.current = baseBytes;
    dlDoneFiles.current = 0;

    const progressCb = (info: DownloadProgressInfo) => {
      dlDoneFiles.current = info.doneFiles;
      const globalDoneFiles = baseDoneFiles.current + info.doneFiles;
      const globalDoneBytes = baseDoneBytes.current + info.doneBytes;
      setDownloadProgress({
        phase: info.phase,
        doneFiles: globalDoneFiles,
        totalFiles: dlFilesRef.current.length,
        doneBytes: globalDoneBytes,
        totalBytes: totalBytesAll.current,
        current: info.current,
      });
    };

    await downloadFiles(filesToRun, progressCb, ac.signal);
  }, []);

  const handleDownloadError = useCallback(async (e: any, filesSnapshot: { url: string; size: number | null }[]) => {
    if (cancelRequested.current) {
      setDlRemaining([]);
      setDlState('cancelled');
      setDownloadResult('Download cancelled.');
      return;
    }
    // paused (network or manual)
    const doneInBatch = dlDoneFiles.current;
    const newRemaining = (dlRemaining.length > 0 ? dlRemaining : filesSnapshot).slice(doneInBatch);
    // delete partial file of the one in progress
    if (newRemaining.length > 0) {
      try { await deletePartialFile(newRemaining[0].url); } catch {}
    }
    setDlRemaining(newRemaining);
    setDlState('paused');
    if (pauseRequested.current) {
      // network drop message
      setDownloadResult('Paused: connection lost. Press Resume when ready.');
    } else {
      setDownloadResult('Download paused.');
    }
  }, [dlRemaining]);

  const startFreshDownload = useCallback(async () => {
    const eff = effectiveSelectedList();
    if (eff.length === 0) {
      Alert.alert('Nothing selected', 'Select at least one item first.');
      return;
    }
    setDownloading(true);
    setDlState('running');
    setDownloadResult(null);
    setDlFiles([]);
    setDlRemaining([]);
    setDownloadProgress({ phase: 'collect', doneFiles: 0, totalFiles: 0, doneBytes: 0, totalBytes: 0, current: 'Collecting files...' });
    pauseRequested.current = false;
    cancelRequested.current = false;
    const ac = new AbortController();
    downloadAbort.current = ac;
    let collected: { url: string; size: number | null }[] = [];
    try {
      collected = await collectFiles(
        eff,
        (info) => setDownloadProgress({ phase: 'collect', doneFiles: info.files, totalFiles: 0, doneBytes: 0, totalBytes: 0, current: info.current }),
        ac.signal,
      );
      if (collected.length === 0) {
        Alert.alert('Nothing to download', 'No files found in selection.');
        setDownloading(false);
        setDlState('idle');
        downloadAbort.current = null;
        return;
      }
      const totalBytes = collected.reduce((a, f) => a + (f.size ?? 0), 0);
      totalBytesAll.current = totalBytes;
      dlFilesRef.current = collected;
      setDlFiles(collected);
      setDlRemaining(collected);
      await runBatch(collected, ac);
      // success
      setDlRemaining([]);
      setDlState('done');
      setDownloadResult(`Saved ${collected.length} file(s) (${formatBytes(totalBytes)}) to device storage.`);
    } catch (e: any) {
      if (e?.message === 'aborted' || e?.name === 'AbortError') {
        await handleDownloadError(e, collected);
      } else {
        Alert.alert('Download failed', e?.message || 'Unknown error');
        setDlState('error');
      }
    } finally {
      setDownloading(false);
      downloadAbort.current = null;
    }
  }, [effectiveSelectedList, runBatch, handleDownloadError]);

  const resumeDownload = useCallback(async () => {
    if (dlRemaining.length === 0) {
      // nothing to resume; start fresh
      startFreshDownload();
      return;
    }
    setDownloading(true);
    setDlState('running');
    pauseRequested.current = false;
    cancelRequested.current = false;
    const ac = new AbortController();
    downloadAbort.current = ac;
    const filesToRun = [...dlRemaining];
    try {
      await runBatch(filesToRun, ac);
      // success: remove completed
      setDlRemaining([]);
      setDlState('done');
      setDownloadResult('Download resumed and completed.');
    } catch (e: any) {
      if (e?.message === 'aborted' || e?.name === 'AbortError') {
        await handleDownloadError(e, filesToRun);
      } else {
        Alert.alert('Download failed', e?.message || 'Unknown error');
        setDlState('error');
      }
    } finally {
      setDownloading(false);
      downloadAbort.current = null;
    }
  }, [dlRemaining, runBatch, handleDownloadError, startFreshDownload]);

  const pauseDownload = useCallback(() => {
    if (!downloading) return;
    pauseRequested.current = true;
    try { downloadAbort.current?.abort(); } catch {}
  }, [downloading]);

  const cancelDownload = useCallback(() => {
    if (!downloading && dlState !== 'paused') return;
    cancelRequested.current = true;
    pauseRequested.current = false;
    try { downloadAbort.current?.abort(); } catch {}
    // if paused (no active abort), clear
    if (!downloading) {
      setDlRemaining([]);
      setDlState('cancelled');
      setDownloadResult('Download cancelled.');
    }
  }, [downloading, dlState]);

  const handleDownloadPress = useCallback(() => {
    if (dlState === 'paused') {
      resumeDownload();
    } else {
      startFreshDownload();
    }
  }, [dlState, resumeDownload, startFreshDownload]);

  const handleOpen = useCallback(() => {
    if (!urlInput.trim()) return;
    loadDirectory(urlInput);
  }, [urlInput, loadDirectory]);

  // ---------- HOME VIEW ----------
  const renderStatusBar = () => {
    if (dlState !== 'running' && dlState !== 'paused') return null;
    const prog = downloadProgress;
    const totalFiles = prog?.totalFiles ?? dlFiles.length;
    const doneFiles = prog?.doneFiles ?? 0;
    const totalBytes = prog?.totalBytes ?? totalBytesAll.current;
    const doneBytes = prog?.doneBytes ?? 0;
    const pct = totalBytes > 0 ? Math.min(100, (doneBytes / totalBytes) * 100) : 0;
    return (
      <View style={styles.statusBar}>
        <View style={styles.statusBarRow}>
          <Ionicons name={dlState === 'paused' ? 'pause-circle' : 'download-outline'} size={16} color="#fff" />
          <Text style={styles.statusBarText} numberOfLines={1}>
            {dlState === 'paused'
              ? `Paused • ${doneFiles}/${totalFiles} files`
              : prog?.phase === 'collect'
              ? `Collecting... ${prog.doneFiles} files`
              : `Downloading ${doneFiles}/${totalFiles} • ${formatBytes(doneBytes)} / ${formatBytes(totalBytes)}`}
          </Text>
          <View style={styles.statusBarBtns}>
            {dlState === 'running' && (
              <Pressable style={styles.statusBarBtn} onPress={pauseDownload}>
                <Ionicons name="pause" size={14} color="#fff" />
              </Pressable>
            )}
            {dlState === 'paused' && (
              <Pressable style={styles.statusBarBtn} onPress={resumeDownload}>
                <Ionicons name="play" size={14} color="#fff" />
              </Pressable>
            )}
            <Pressable style={styles.statusBarBtn} onPress={cancelDownload}>
              <Ionicons name="close" size={14} color="#fff" />
            </Pressable>
          </View>
        </View>
        {dlState === 'running' && prog?.phase === 'download' && (
          <View style={styles.statusBarTrack}>
            <View style={[styles.statusBarFill, { width: `${pct}%` }]} />
          </View>
        )}
      </View>
    );
  };

  if (view === 'home') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        {renderStatusBar()}
        <ScrollView contentContainerStyle={styles.homeContent}>
          <View style={styles.headerRow}>
            <Ionicons name="folder-open" size={28} color="#4DA3FF" />
            <Text style={styles.title}>OpenDir Downloader</Text>
          </View>
          <Text style={styles.subtitle}>
            Paste an open directory URL to browse, select and download its files.
          </Text>

          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              placeholder="https://example.com/files/"
              placeholderTextColor="#6B7280"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={urlInput}
              onChangeText={setUrlInput}
              onSubmitEditing={handleOpen}
            />
            <Pressable style={styles.openBtn} onPress={handleOpen} disabled={loading}>
              {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.openBtnText}>Open</Text>}
            </Pressable>
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {recent.length > 0 && (
            <View style={styles.recentBlock}>
              <Text style={styles.sectionLabel}>Recent</Text>
              {recent.map((u) => (
                <Pressable key={u} style={styles.recentItem} onPress={() => { setUrlInput(u); loadDirectory(u); }}>
                  <Ionicons name="time-outline" size={16} color="#9CA3AF" />
                  <Text style={styles.recentText} numberOfLines={1}>{u}</Text>
                </Pressable>
              ))}
            </View>
          )}

          <View style={styles.hintBlock}>
            <Text style={styles.hintTitle}>Tips</Text>
            <Text style={styles.hintText}>• Works with Apache/Nginx/Python http.server directory listings.</Text>
            <Text style={styles.hintText}>• Tap a folder name to open it; tap the checkbox to select.</Text>
            <Text style={styles.hintText}>• "Select all / Clear" selects everything on the current page.</Text>
            <Text style={styles.hintText}>• Use "Calculate sizes" to get a total size overview.</Text>
            <Text style={styles.hintText}>• Downloads run in the background; progress shows at the top. They pause automatically if the connection drops.</Text>
            {isWeb ? <Text style={styles.hintText}>• Running in browser: downloads save to your Downloads folder.</Text> : <Text style={styles.hintText}>• On iPhone, files save to the Files app (On My iPhone → OpenDir Downloader).</Text>}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ---------- BROWSER VIEW ----------
  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      {renderStatusBar()}
      {/* Top bar */}
      <View style={styles.topBar}>
        <Pressable onPress={() => setView('home')} style={styles.iconBtn}>
          <Ionicons name="home-outline" size={22} color="#E5E7EB" />
        </Pressable>
        <View style={styles.pathWrap}>
          <Text style={styles.pathText} numberOfLines={1}>{currentUrl}</Text>
        </View>
        <Pressable onPress={goUp} style={styles.iconBtn}>
          <Ionicons name="arrow-up-outline" size={22} color="#E5E7EB" />
        </Pressable>
      </View>

      {/* Action bar */}
      <View style={styles.actionBar}>
        <Pressable style={styles.actionBtn} onPress={selectAll}>
          <Ionicons name="checkbox" size={16} color="#4DA3FF" />
          <Text style={styles.actionBtnText}>Select all</Text>
        </Pressable>
        <Pressable style={styles.actionBtn} onPress={selectNone}>
          <Ionicons name="square-outline" size={16} color="#9CA3AF" />
          <Text style={styles.actionBtnText}>Clear</Text>
        </Pressable>
        <Pressable style={styles.actionBtn} onPress={invertSelection}>
          <Ionicons name="swap-horizontal" size={16} color="#9CA3AF" />
          <Text style={styles.actionBtnText}>Invert</Text>
        </Pressable>
        <Pressable style={[styles.actionBtn, styles.primaryBtn]} onPress={startScan} disabled={scanning || selectedCount === 0}>
          {scanning ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="calculator-outline" size={16} color="#fff" />}
          <Text style={styles.primaryBtnText}>Sizes</Text>
        </Pressable>
      </View>

      {loading && (
        <View style={styles.loadingRow}>
          <ActivityIndicator color="#4DA3FF" />
          <Text style={styles.loadingText}>Loading...</Text>
        </View>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <ScrollView contentContainerStyle={styles.listContent}>
        {entries.map((e) => {
          const isSel = selected.has(e.url);
          return (
            <View key={e.url} style={styles.row}>
              <Pressable style={styles.checkbox} onPress={() => toggleSelect(e.url)}>
                <Ionicons
                  name={isSel ? 'checkbox' : 'square-outline'}
                  size={22}
                  color={isSel ? '#4DA3FF' : '#6B7280'}
                />
              </Pressable>
              <Pressable
                style={styles.rowMain}
                onPress={() => {
                  if (e.kind === 'dir') loadDirectory(e.url);
                }}
              >
                <Ionicons
                  name={e.kind === 'dir' ? 'folder' : 'document-outline'}
                  size={20}
                  color={e.kind === 'dir' ? '#F59E0B' : '#9CA3AF'}
                />
                <View style={styles.rowText}>
                  <Text style={styles.rowName} numberOfLines={1}>{e.name}</Text>
                  <Text style={styles.rowMeta}>
                    {e.kind === 'dir' ? 'Folder' : 'File'}
                    {e.size != null ? `  •  ${formatBytes(e.size)}` : ''}
                  </Text>
                </View>
                {e.kind === 'dir' && <Ionicons name="chevron-forward" size={18} color="#6B7280" />}
              </Pressable>
            </View>
          );
        })}
        {!loading && entries.length === 0 && !error && (
          <Text style={styles.emptyText}>Empty directory.</Text>
        )}
      </ScrollView>

      {/* Bottom panel: selection summary + actions */}
      <View style={styles.bottomPanel}>
        {scanning && scanProgress && (
          <View style={styles.progressBlock}>
            <Text style={styles.progressText}>
              Scanning... {scanProgress.files} items • {formatBytes(scanProgress.bytes)}
            </Text>
            <Text style={styles.progressSub} numberOfLines={1}>{scanProgress.current}</Text>
            <Pressable style={styles.cancelBtn} onPress={cancelScan}>
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
          </View>
        )}
        {scanCapped && (
          <Text style={styles.warnText}>Scan capped at {2000} pages; sizes may be incomplete.</Text>
        )}

        {dlState === 'running' && downloadProgress && (
          <View style={styles.progressBlock}>
            <Text style={styles.progressText}>
              {downloadProgress.phase === 'collect'
                ? `Collecting... ${downloadProgress.doneFiles} files`
                : `Downloading ${downloadProgress.doneFiles}/${downloadProgress.totalFiles} • ${formatBytes(downloadProgress.doneBytes)} / ${formatBytes(downloadProgress.totalBytes)}`}
            </Text>
            <Text style={styles.progressSub} numberOfLines={1}>{downloadProgress.current}</Text>
          </View>
        )}

        {downloadResult && dlState !== 'running' && (
          <Text style={styles.resultText}>{downloadResult}</Text>
        )}

        <View style={styles.summaryRow}>
          <Pressable onPress={() => setShowOverview((v) => !v)} style={styles.summaryLeft}>
            <Ionicons name="pie-chart-outline" size={18} color="#4DA3FF" />
            <Text style={styles.summaryText}>
              {selectedCount} selected • {formatBytes(effectiveBytesKnown)}
              {hasUnknown ? '+' : ''}
            </Text>
            <Ionicons name={showOverview ? 'chevron-down' : 'chevron-up'} size={16} color="#9CA3AF" />
          </Pressable>
          <Pressable
            style={[styles.downloadBtn, (selectedCount === 0 || downloading) && styles.disabledBtn]}
            onPress={handleDownloadPress}
            disabled={selectedCount === 0 || downloading}
          >
            {downloading ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="download-outline" size={18} color="#fff" />}
            <Text style={styles.downloadBtnText}>{dlState === 'paused' ? 'Resume' : 'Download'}</Text>
          </Pressable>
        </View>

        {showOverview && (
          <ScrollView style={styles.overviewBox} nestedScrollEnabled>
            <Text style={styles.overviewTitle}>Size overview (selected)</Text>
            {effective.length === 0 && <Text style={styles.overviewEmpty}>Nothing selected.</Text>}
            {effective.map((s) => (
              <View key={s.url} style={styles.overviewRow}>
                <Ionicons name={s.kind === 'dir' ? 'folder' : 'document-outline'} size={14} color={s.kind === 'dir' ? '#F59E0B' : '#9CA3AF'} />
                <Text style={styles.overviewName} numberOfLines={1}>{s.name}</Text>
                <Text style={styles.overviewSize}>{formatBytes(s.size)}</Text>
              </View>
            ))}
            <View style={styles.overviewTotal}>
              <Text style={styles.overviewTotalLabel}>Total</Text>
              <Text style={styles.overviewTotalValue}>
                {formatBytes(effectiveBytesKnown)}{hasUnknown ? ' (some unknown)' : ''}
              </Text>
            </View>
            <Text style={styles.overviewHint}>
              Tap "Sizes" to calculate folder sizes.
            </Text>
          </ScrollView>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B0F19' },
  homeContent: { padding: 20, gap: 16 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  title: { fontSize: 24, fontWeight: '700', color: '#F9FAFB' },
  subtitle: { fontSize: 14, color: '#9CA3AF', lineHeight: 20 },
  inputRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  input: {
    flex: 1, backgroundColor: '#111827', color: '#F9FAFB', borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 14, borderWidth: 1, borderColor: '#1F2937',
  },
  openBtn: { backgroundColor: '#2563EB', borderRadius: 10, paddingHorizontal: 18, justifyContent: 'center' },
  openBtnText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  error: { color: '#F87171', fontSize: 13, marginTop: 4 },
  recentBlock: { marginTop: 8 },
  sectionLabel: { color: '#9CA3AF', fontSize: 12, fontWeight: '600', marginBottom: 6, textTransform: 'uppercase' },
  recentItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#1F2937' },
  recentText: { color: '#D1D5DB', fontSize: 13, flex: 1 },
  hintBlock: { marginTop: 12, backgroundColor: '#111827', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#1F2937' },
  hintTitle: { color: '#E5E7EB', fontWeight: '600', marginBottom: 6 },
  hintText: { color: '#9CA3AF', fontSize: 12, lineHeight: 18 },
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#1F2937', gap: 8 },
  iconBtn: { padding: 6 },
  pathWrap: { flex: 1 },
  pathText: { color: '#D1D5DB', fontSize: 12 },
  actionBar: { flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#1F2937', flexWrap: 'wrap' },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#111827', borderWidth: 1, borderColor: '#1F2937' },
  actionBtnText: { color: '#D1D5DB', fontSize: 12 },
  primaryBtn: { backgroundColor: '#2563EB', borderColor: '#2563EB' },
  primaryBtnText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  loadingText: { color: '#9CA3AF', fontSize: 13 },
  listContent: { paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#111827' },
  checkbox: { paddingRight: 8 },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowText: { flex: 1 },
  rowName: { color: '#F3F4F6', fontSize: 14 },
  rowMeta: { color: '#6B7280', fontSize: 11, marginTop: 2 },
  emptyText: { color: '#6B7280', textAlign: 'center', marginTop: 40 },
  bottomPanel: { borderTopWidth: 1, borderTopColor: '#1F2937', padding: 12, gap: 8, backgroundColor: '#0F172A' },
  progressBlock: { gap: 4 },
  progressText: { color: '#E5E7EB', fontSize: 13, fontWeight: '600' },
  progressSub: { color: '#6B7280', fontSize: 11 },
  cancelBtn: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, backgroundColor: '#374151' },
  cancelBtnText: { color: '#E5E7EB', fontSize: 12 },
  warnText: { color: '#FBBF24', fontSize: 12 },
  resultText: { color: '#34D399', fontSize: 13 },
  summaryRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  summaryLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  summaryText: { color: '#E5E7EB', fontSize: 13, fontWeight: '600' },
  downloadBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#2563EB', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10 },
  disabledBtn: { opacity: 0.5 },
  downloadBtnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  overviewBox: { maxHeight: 220, backgroundColor: '#111827', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#1F2937' },
  overviewTitle: { color: '#E5E7EB', fontWeight: '600', marginBottom: 6 },
  overviewEmpty: { color: '#6B7280', fontSize: 12 },
  overviewRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 3 },
  overviewName: { flex: 1, color: '#D1D5DB', fontSize: 12 },
  overviewSize: { color: '#9CA3AF', fontSize: 12 },
  overviewTotal: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: '#1F2937' },
  overviewTotalLabel: { color: '#E5E7EB', fontWeight: '700' },
  overviewTotalValue: { color: '#4DA3FF', fontWeight: '700' },
  overviewHint: { color: '#6B7280', fontSize: 11, marginTop: 6 },
  // status bar progress tracker
  statusBar: { backgroundColor: '#1E3A8A', paddingHorizontal: 12, paddingVertical: 6, gap: 4 },
  statusBarRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusBarText: { flex: 1, color: '#fff', fontSize: 12, fontWeight: '600' },
  statusBarBtns: { flexDirection: 'row', gap: 6 },
  statusBarBtn: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(255,255,255,0.15)' },
  statusBarTrack: { height: 3, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 2, overflow: 'hidden' },
  statusBarFill: { height: 3, backgroundColor: '#60A5FA' },
});