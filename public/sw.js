/*
 * 文档工具箱的 Service Worker，只在用户打开“Office 转 PDF”时才注册。它做两件事：
 *
 * 1. 跨源隔离：GitHub Pages 不能配置响应头，这里给同源响应加上 COOP / COEP，
 *    页面因此获得 crossOriginIsolated，LibreOffice 的多线程 WebAssembly 才能用 SharedArrayBuffer。
 * 2. 引擎文件：页面请求 engine/<版本>/soffice.wasm 和 soffice.data 时，
 *    这里按 manifest.json 找到带内容哈希的压缩文件（engine/files/<名字>.<哈希>.br 或 .gz），
 *    优先从缓存取，边解压边交给页面。解不了 brotli 时通知页面，页面改下 gzip 版。
 */
const ENGINE_FILE = /\/engine\/([^/]+)\/(soffice\.wasm|soffice\.data)$/;
const TYPES = { wasm: 'application/wasm', data: 'application/octet-stream' };
const STORE = 'doc-engine-store';
const scope = self.registration.scope;

// 给不自带 brotli 解压的浏览器（Chrome、Edge）准备的 WebAssembly 解码器，构建时生成
try {
  importScripts('brotli-dec.js');
} catch (e) {
  console.warn('brotli decoder script missing', e);
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function isolate(headers) {
  const h = new Headers(headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return h;
}

const manifests = new Map();
function manifest(version) {
  if (!manifests.has(version)) {
    const p = fetch(new URL(`engine/${version}/manifest.json`, scope)).then((r) => {
      if (!r.ok) throw new Error(`manifest ${r.status}`);
      return r.json();
    });
    p.catch(() => manifests.delete(version));
    manifests.set(version, p);
  }
  return manifests.get(version);
}

let wasmDecoder = null;
/** 返回一个生成 brotli 解压流的函数；都不可用时返回 null。 */
function brotliDecoder() {
  try {
    new DecompressionStream('brotli');
    return Promise.resolve(() => new DecompressionStream('brotli'));
  } catch {}
  wasmDecoder ??= (async () => {
    if (!self.BrotliDec) return null;
    const r = await fetch(new URL('brotli-dec.wasm', scope));
    if (!r.ok) throw new Error(`decoder ${r.status}`);
    self.BrotliDec.init(await r.arrayBuffer());
    const make = () => self.BrotliDec.transform();
    const out = await new Response(new Blob([CHECK]).stream().pipeThrough(make())).text();
    if (out !== 'doc-convert-web brotli check') throw new Error('decoder self-check failed');
    return make;
  })().catch((e) => {
    console.warn('brotli decoder unavailable', e);
    return null;
  });
  return wasmDecoder;
}

// "doc-convert-web brotli check" 的 brotli 压缩结果，用来自检解码器
const CHECK = new Uint8Array([27, 27, 0, 248, 197, 109, 108, 93, 199, 241, 30, 171, 17, 4, 66, 4, 85, 41, 3, 149, 35, 205, 72, 7, 131, 242, 75, 208, 250, 166, 1]);

/** 告诉页面 brotli 解不了，页面会改用 gzip 版重新下载。 */
function reportBrotliFailure(e) {
  console.warn('brotli decode failed', e);
  self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'doc-engine-brotli-failed' })));
}

/** 解压出错时通知页面。 */
function watched(stream) {
  const reader = stream.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        reportBrotliFailure(e);
        controller.error(e);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

async function engineFile(version, name) {
  const f = (await manifest(version)).files[name];
  const base = new URL(`engine/files/${name}.${f.hash}.`, scope).href;
  const headers = isolate({ 'Content-Type': TYPES[name.split('.').pop()] });
  const cache = await caches.open(STORE);
  const br = await cache.match(base + 'br');
  if (br) {
    const decoder = await brotliDecoder();
    if (decoder) return new Response(watched(br.body.pipeThrough(decoder())), { status: 200, headers });
    reportBrotliFailure(new Error('no brotli decoder'));
    return new Response(null, { status: 500 });
  }
  // 没有缓存时（页面通常会先下载好，这里只是兜底）从网络取 gzip 版
  let gz = await cache.match(base + 'gz');
  if (!gz) {
    gz = await fetch(base + 'gz');
    if (!gz.ok) return gz;
  }
  return new Response(gz.body.pipeThrough(new DecompressionStream('gzip')), { status: 200, headers });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 压缩好的引擎文件由页面自己分段下载，直接走网络
  if (url.pathname.includes('/engine/files/')) return;
  const m = url.pathname.match(ENGINE_FILE);
  if (m) {
    event.respondWith(engineFile(m[1], m[2]));
    return;
  }
  event.respondWith(
    fetch(req).then((res) => {
      if (res.status === 0 || res.type === 'opaque') return res;
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: isolate(res.headers) });
    }),
  );
});
