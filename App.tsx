import React, { useState, useRef, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  Pressable,
  ScrollView,
  ActivityIndicator,
  SafeAreaView,
  Platform,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { parseDirectory, fetchText } from './src/parse';
import { normalizeDirUrl } from './src/url';
import { formatBytes } from './src/url';
import type { Entry, SelItem, SizeCache, ScanProgress, DownloadProgressInfo } from './src/types';
import { scanSelectedSizes } from './src/scan';
import { collectFiles, downloadFiles, isWeb } from './src/download';

const MAX_RECENT = 8;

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
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [downloadResult, setDownloadResult] = useState<string | null>(null);
  const [showOverview, setShowOverview] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);

  const scanAbort = useRef<AbortController | null>(null);
  const downloadAbort = useRef<AbortController | null>(null);

  const mergeMeta = useCallback((list: Entry[]) => {
    setSelectedMeta((prev) => {
      const next = { ...prev };
      for (const e of list) {
        if (!next[e.url]) {
          next[e.url] = { url: e.url, name: e.name, kind: e.kind, size: e.size };
        } else {
          // prefer known size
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
      const html = await fetchText(url);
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
    // navigate to parent directory
    try {
      const u = new URL(currentUrl);
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length <= 1) {
        // root
        u.pathname = '/';
        loadDirectory(u.toString());
        return;
      }
      parts.pop();
      u.pathname = '/' + parts.join('/') + '/';
      loadDirectory(u.toString());
    } catch {
      // fallback string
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

  // effective selected: drop descendants of selected folders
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

  const startDownload = useCallback(async () => {
    if (downloading) return;
    const eff = effectiveSelectedList();
    if (eff.length === 0) {
      Alert.alert('Nothing selected', 'Select at least one item first.');
      return;
    }
    setDownloading(true);
    setDownloadResult(null);
    setDownloadProgress({ phase: 'collect', doneFiles: 0, totalFiles: 0, doneBytes: 0, totalBytes: 0, current: '' });
    const ac = new AbortController();
    downloadAbort.current = ac;
    try {
      // collect
      setDownloadProgress({ phase: 'collect', doneFiles: 0, totalFiles: 0, doneBytes: 0, totalBytes: 0, current: 'Collecting files...' });
      const files = await collectFiles(
        eff,
        (info) => setDownloadProgress({ phase: 'collect', doneFiles: info.files, totalFiles: 0, doneBytes: 0, totalBytes: 0, current: info.current }),
        ac.signal,
      );
      if (files.length === 0) {
        Alert.alert('Nothing to download', 'No files found in selection.');
        setDownloading(false);
        return;
      }
      const totalBytes = files.reduce((a, f) => a + (f.size ?? 0), 0);
      setDownloadProgress({ phase: 'download', doneFiles: 0, totalFiles: files.length, doneBytes: 0, totalBytes, current: files[0]?.url || '' });
      const res = await downloadFiles(
        files,
        (info) => setDownloadProgress(info),
        ac.signal,
      );
      setDownloadResult(`Saved ${res.count} file(s) (${formatBytes(res.bytes)}) to ${res.savedTo}`);
    } catch (e: any) {
      if (e?.message !== 'aborted' && e?.name !== 'AbortError') {
        Alert.alert('Download failed', e?.message || 'Unknown error');
      } else {
        setDownloadResult('Download cancelled.');
      }
    } finally {
      setDownloading(false);
      downloadAbort.current = null;
    }
  }, [effectiveSelectedList]);

  const cancelDownload = useCallback(() => {
    downloadAbort.current?.abort();
  }, []);

  const handleOpen = useCallback(() => {
    if (!urlInput.trim()) return;
    loadDirectory(urlInput);
  }, [urlInput, loadDirectory]);

  // ---------- HOME VIEW ----------
  if (view === 'home') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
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

        {downloading && downloadProgress && (
          <View style={styles.progressBlock}>
            <Text style={styles.progressText}>
              {downloadProgress.phase === 'collect'
                ? `Collecting... ${downloadProgress.doneFiles} files`
                : `Downloading ${downloadProgress.doneFiles}/${downloadProgress.totalFiles} • ${formatBytes(downloadProgress.doneBytes)} / ${formatBytes(downloadProgress.totalBytes)}`}
            </Text>
            <Text style={styles.progressSub} numberOfLines={1}>{downloadProgress.current}</Text>
            <Pressable style={styles.cancelBtn} onPress={cancelDownload}>
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
          </View>
        )}

        {downloadResult && !downloading && (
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
            onPress={startDownload}
            disabled={selectedCount === 0 || downloading}
          >
            {downloading ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="download-outline" size={18} color="#fff" />}
            <Text style={styles.downloadBtnText}>Download</Text>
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
});