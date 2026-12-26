// Metro config. Adds a small same-origin proxy (/__proxy?url=...) to the Expo
// dev server so the browser version can read servers that send no CORS header.
// The native iPhone app does not use this proxy.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const originalEnhance = config.server && config.server.enhanceMiddleware;

function isBlockedHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.localhost')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

async function handleProxy(req, res) {
  const send = (status, text) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'x-opendir-proxy': '1' });
    res.end(text);
  };
  try {
    const parsed = new URL(req.url, 'http://localhost');
    if (parsed.pathname !== '/__proxy') return false;
    const target = parsed.searchParams.get('url') || '';
    let u;
    try {
      u = new URL(target);
    } catch {
      send(400, 'Bad url');
      return true;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      send(400, 'Only http and https are allowed');
      return true;
    }
    if (isBlockedHost(u.hostname)) {
      send(403, 'Blocked host');
      return true;
    }

    const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
    const headers = {
      'user-agent': 'Mozilla/5.0 (compatible; OpenDirDownloader/1.0)',
      accept: req.headers.accept || '*/*',
    };
    if (req.headers.range) headers.range = req.headers.range;

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const upstream = await fetch(u.toString(), { method, headers, redirect: 'follow', signal: controller.signal });
    const outHeaders = { 'x-opendir-proxy': '1', 'cache-control': 'no-store' };
    for (const name of ['content-type', 'content-disposition', 'accept-ranges', 'last-modified', 'etag']) {
      const v = upstream.headers.get(name);
      if (v) outHeaders[name] = v;
    }
    const encoding = upstream.headers.get('content-encoding');
    const length = upstream.headers.get('content-length');
    if (method === 'HEAD' && length) outHeaders['content-length'] = length;

    res.writeHead(upstream.status, outHeaders);
    if (method === 'HEAD' || !upstream.body) {
      res.end();
      return true;
    }
    const { Readable } = require('stream');
    const nodeBody = Readable.fromWeb(upstream.body);
    nodeBody.on('error', () => res.destroy());
    nodeBody.pipe(res);
    await new Promise((resolve) => res.on('finish', resolve).on('close', resolve).on('error', resolve));
    if (encoding) {
      // nothing to do; kept for clarity
    }
    return true;
  } catch (e) {
    if (!res.headersSent) send(502, 'Proxy error: ' + (e && e.message ? e.message : 'unknown'));
    else res.destroy();
    return true;
  }
}

config.server = {
  ...config.server,
  enhanceMiddleware: (metroMiddleware, server) => {
    const base = originalEnhance ? originalEnhance(metroMiddleware, server) : metroMiddleware;
    return (req, res, next) => {
      if (typeof req.url === 'string' && req.url.startsWith('/__proxy')) {
        handleProxy(req, res).then(
          (handled) => {
            if (!handled) base(req, res, next);
          },
          () => {
            if (!res.headersSent) res.writeHead(502, { 'x-opendir-proxy': '1' });
            res.end();
          },
        );
        return;
      }
      return base(req, res, next);
    };
  },
};

module.exports = config;
