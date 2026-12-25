/*
 * 文档工具箱的 Service Worker，只在用户打开“Office 转 PDF”时才注册。它做两件事：
 *
 * 1. 跨源隔离：GitHub Pages 不能配置响应头，这里给同源响应加上 COOP / COEP，
 *    页面因此获得 crossOriginIsolated，LibreOffice 的多线程 WebAssembly 才能用 SharedArrayBuffer。
 * 2. 引擎文件：soffice.wasm、soffice.data 和字体在服务器上只有预先 gzip 的 .gz 版本，
 *    这里从 Cache Storage（没有就从网络）取 .gz，用 DecompressionStream 边下边解压后交给页面。
 */
const ENGINE_FILE = /\/engine\/([^/]+)\/(soffice\.wasm|soffice\.data|NotoSansSC-Regular\.otf)$/;
const TYPES = { wasm: 'application/wasm', data: 'application/octet-stream', otf: 'font/otf' };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function isolate(headers) {
  const h = new Headers(headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return h;
}

async function engineFile(request, version, name) {
  const gzUrl = request.url + '.gz';
  const cache = await caches.open(`doc-engine-${version}`);
  let res = await cache.match(gzUrl);
  if (!res) {
    res = await fetch(gzUrl);
    if (!res.ok) return res;
    await cache.put(gzUrl, res.clone());
  }
  const headers = isolate({ 'Content-Type': TYPES[name.split('.').pop()] });
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip')), { status: 200, headers });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 引擎压缩包由页面自己分段下载，直接走网络
  if (url.pathname.endsWith('.gz')) return;
  const m = url.pathname.match(ENGINE_FILE);
  if (m) {
    event.respondWith(engineFile(req, m[1], m[2]));
    return;
  }
  event.respondWith(
    fetch(req).then((res) => {
      if (res.status === 0 || res.type === 'opaque') return res;
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: isolate(res.headers) });
    }),
  );
});
