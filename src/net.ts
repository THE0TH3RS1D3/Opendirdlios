import { Platform } from 'react-native';

const isWeb = Platform.OS === 'web';

// Origins where a direct browser request failed (usually because the server
// sends no CORS header). Later requests to these origins use the dev proxy.
const corsFailedOrigins = new Set<string>();

function originOfUrl(u: string): string {
  const m = u.match(/^([a-z][a-z0-9+.-]*:\/\/[^/]+)/i);
  return m ? m[1].toLowerCase() : u;
}

function isAbortError(e: unknown, init?: RequestInit): boolean {
  const signal = init && (init.signal as AbortSignal | undefined);
  if (signal && signal.aborted) return true;
  return !!e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError';
}

/**
 * fetch() that also works in the browser for servers without CORS headers.
 * On web, a failed direct request is retried through /__proxy?url=... which is
 * served by the Expo dev server (see metro.config.js). On native it is a plain
 * fetch; CORS does not apply there.
 */
export async function smartFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!isWeb) return fetch(url, init);

  const origin = originOfUrl(url);
  if (!corsFailedOrigins.has(origin)) {
    try {
      return await fetch(url, init);
    } catch (e) {
      if (isAbortError(e, init)) throw e;
      corsFailedOrigins.add(origin);
    }
  }

  const res = await fetch('/__proxy?url=' + encodeURIComponent(url), init).catch((e) => {
    if (isAbortError(e, init)) throw e;
    throw new Error('Could not reach this server from the browser.');
  });
  if (!res.headers.get('x-opendir-proxy')) {
    throw new Error('This server blocks browser requests (CORS). Open it in the iPhone app.');
  }
  return res;
}
