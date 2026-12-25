/**
 * 管理按需下载的 LibreOffice 引擎：跨源隔离、带进度的下载、Cache Storage 缓存、清理。
 * 只有“Office 转 PDF”工具会加载这个模块。
 */
import { UserError } from '../converters/errors';
import type { MessageKey } from '../i18n';
import { decompress, disableBrotli, preferredFormat, type Format } from './compression';

export interface EngineFile {
  /** 解压后的大小 */
  raw: number;
  /** 原始内容的哈希（前 16 位），文件名里带着它，内容不变文件名就不变 */
  hash: string;
  gz: number;
  gzSha: string;
  br: number;
  brSha: string;
}

export interface Manifest {
  version: string;
  engine: string;
  files: Record<string, EngineFile>;
}

export const CORE_FILES = ['soffice.wasm', 'soffice.data'];

/** 引擎以外按需下载的字体。 */
export function fontFiles(m: Manifest): string[] {
  return Object.keys(m.files).filter((n) => !CORE_FILES.includes(n));
}
const CACHE_PREFIX = 'doc-engine-';
/**
 * 所有引擎文件放在同一个缓存里，以文件地址为键，地址里带着内容哈希。
 * 网站升级后，内容没变的文件地址也不变，直接用缓存，不用重新下载。
 */
const STORE = CACHE_PREFIX + 'store';
const RELOAD_FLAG = 'doc-engine-isolation-reload';

/** 站点根目录（GitHub Pages 上是 /doc-convert-web/）。 */
export function siteBase(): URL {
  return new URL(import.meta.env.BASE_URL, location.href);
}

export function engineBase(version: string): string {
  return new URL(`engine/${version}/`, siteBase()).href;
}

export async function loadManifest(): Promise<Manifest> {
  const cur = await fetch(new URL('engine/current.json', siteBase()), { cache: 'no-cache' });
  if (!cur.ok) throw new UserError('engine.notDeployed');
  const { version } = (await cur.json()) as { version: string };
  const res = await fetch(new URL('manifest.json', engineBase(version)));
  if (!res.ok) throw new UserError('engine.manifestFailed');
  return res.json();
}

export function supportsEngine(): MessageKey | null {
  if (!('serviceWorker' in navigator)) return 'engine.noServiceWorker';
  if (typeof DecompressionStream === 'undefined') return 'engine.tooOld';
  if (typeof WebAssembly === 'undefined') return 'engine.noWasm';
  return null;
}

/**
 * 确保页面处于跨源隔离状态。第一次使用时需要注册 Service Worker 并刷新一次页面；
 * 返回 false 表示页面正在刷新。
 */
export async function ensureIsolation(): Promise<boolean> {
  if (window.crossOriginIsolated && navigator.serviceWorker.controller) {
    sessionStorage.removeItem(RELOAD_FLAG);
    return true;
  }
  await navigator.serviceWorker.register(new URL('sw.js', siteBase()), { scope: siteBase().pathname });
  await navigator.serviceWorker.ready;
  if (sessionStorage.getItem(RELOAD_FLAG)) {
    sessionStorage.removeItem(RELOAD_FLAG);
    throw new UserError('engine.isolationFailed');
  }
  sessionStorage.setItem(RELOAD_FLAG, '1');
  location.reload();
  return false;
}

/** 一个引擎文件某种压缩格式的下载地址。 */
export function fileUrl(m: Manifest, name: string, format: Format): string {
  return new URL(`engine/files/${name}.${m.files[name].hash}.${format}`, siteBase()).href;
}

async function sha256(blob: Blob): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let migrated: Promise<void> | null = null;

/**
 * 旧版网站按引擎版本分缓存（doc-engine-<版本>），里面是 .gz 文件。
 * 内容和现在的 .gz 完全一样（校验哈希）的，搬进新缓存，这样已经下载过的人不用重下；其余的丢掉。
 */
function migrateOldCaches(m: Manifest): Promise<void> {
  migrated ??= (async () => {
    const store = await caches.open(STORE);
    for (const key of await caches.keys()) {
      if (!key.startsWith(CACHE_PREFIX) || key === STORE) continue;
      try {
        const old = await caches.open(key);
        for (const req of await old.keys()) {
          const name = decodeURIComponent(new URL(req.url).pathname.split('/').pop() ?? '').replace(/\.gz$/, '');
          const f = m.files[name];
          if (!f) continue;
          const url = fileUrl(m, name, 'gz');
          if ((await store.match(url)) || (await store.match(fileUrl(m, name, 'br')))) continue;
          const blob = await (await old.match(req))?.blob();
          if (blob && blob.size === f.gz && (await sha256(blob)) === f.gzSha) {
            await store.put(url, new Response(blob, { headers: { 'Content-Type': 'application/gzip' } }));
          }
        }
      } catch (e) {
        console.warn('engine cache migration', e);
      }
      await caches.delete(key);
    }
  })();
  return migrated;
}

/** 已缓存的文件，以及各自缓存的是哪种格式。 */
export async function cachedFormats(m: Manifest): Promise<Map<string, Format>> {
  await migrateOldCaches(m);
  const store = await caches.open(STORE);
  const have = new Map<string, Format>();
  for (const name of Object.keys(m.files)) {
    for (const format of ['br', 'gz'] as const) {
      if (!have.has(name) && (await store.match(fileUrl(m, name, format)))) have.set(name, format);
    }
  }
  return have;
}

export async function cachedFiles(m: Manifest): Promise<Set<string>> {
  return new Set((await cachedFormats(m)).keys());
}

/** 删掉当前版本用不到的文件。 */
async function prune(m: Manifest): Promise<void> {
  const keep = new Set(Object.keys(m.files).flatMap((n) => [fileUrl(m, n, 'br'), fileUrl(m, n, 'gz')]));
  const store = await caches.open(STORE);
  for (const req of await store.keys()) if (!keep.has(req.url)) await store.delete(req);
}

export async function clearEngineCache(): Promise<void> {
  for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX)) await caches.delete(key);
}

/** brotli 出过错时调用：以后只用 gzip，并删掉已缓存的 brotli 文件。 */
export async function dropBrotli(m: Manifest): Promise<void> {
  disableBrotli();
  const store = await caches.open(STORE);
  for (const name of Object.keys(m.files)) await store.delete(fileUrl(m, name, 'br'));
}

export interface DownloadProgress {
  /** 已下载的压缩后字节数。 */
  loaded: number;
  total: number;
  file: string;
}

/** 下载时每个文件的大小（取决于这个浏览器用哪种压缩格式）。 */
export function downloadSize(m: Manifest, name: string, format: Format): number {
  return m.files[name][format];
}

/** 下载还没缓存的文件，校验后存进 Cache Storage，并汇报进度。 */
export async function downloadFiles(m: Manifest, names: string[], onProgress: (p: DownloadProgress) => void): Promise<void> {
  const store = await caches.open(STORE);
  const have = await cachedFiles(m);
  const format = await preferredFormat();
  const todo = names.filter((n) => !have.has(n));
  const total = todo.reduce((s, n) => s + downloadSize(m, n, format), 0);
  let loaded = 0;
  for (const name of todo) {
    const url = fileUrl(m, name, format);
    const size = downloadSize(m, name, format);
    const base = loaded;
    const blob = await fetchInChunks(url, size, (n) => {
      loaded = base + n;
      onProgress({ loaded, total, file: name });
    });
    if (blob.size !== size || (await sha256(blob)) !== m.files[name][format === 'br' ? 'brSha' : 'gzSha']) {
      throw new UserError('engine.incomplete', { name });
    }
    await store.put(url, new Response(blob, { headers: { 'Content-Type': format === 'br' ? 'application/x-brotli' : 'application/gzip' } }));
    loaded = base + size;
  }
  await prune(m);
}

const CHUNK = 4 * 1024 * 1024;

/**
 * 分段下载（HTTP Range，每段 4 MB），每段失败最多重试 3 次。
 * 一次下几十 MB 时，网络稍有中断整个文件就要重来；有的代理还会掐断太大的响应。
 * 服务器不支持 Range 时退回到一次下完。
 */
async function fetchInChunks(url: string, size: number, onBytes: (n: number) => void): Promise<Blob> {
  const parts: Blob[] = [];
  let pos = 0;
  while (pos < size) {
    const end = Math.min(pos + CHUNK, size) - 1;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${pos}-${end}` }, cache: 'no-store' });
        if (res.status === 200 && pos === 0) return await readBody(res, (n) => onBytes(n));
        if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
        const part = await readBody(res, (n) => onBytes(pos + n));
        if (part.size !== end - pos + 1) throw new Error(`short range ${part.size}`);
        parts.push(part);
        pos = end + 1;
        break;
      } catch (e) {
        onBytes(pos);
        if (attempt >= 4) {
          console.error(e);
          throw new UserError('engine.network');
        }
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }
  return new Blob(parts);
}

async function readBody(res: Response, onBytes: (n: number) => void): Promise<Blob> {
  if (!res.body) throw new Error('empty body');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.byteLength;
    onBytes(n);
  }
  return new Blob(chunks as BlobPart[]);
}

/** 从缓存读出一个文件并解压。 */
export async function readCachedFile(m: Manifest, name: string): Promise<Uint8Array> {
  const store = await caches.open(STORE);
  for (const format of ['br', 'gz'] as const) {
    const res = await store.match(fileUrl(m, name, format));
    if (res?.body) return decompress(res.body, format);
  }
  throw new UserError('engine.notCached', { name });
}

export interface TransferStat {
  name: string;
  /** 实际网络传输的字节数（含压缩），从缓存读取时为 0。 */
  transfer: number;
  /** 解压后的字节数。 */
  decoded: number;
}

/** 从浏览器的资源计时里读出本页面每个文件的实际传输量。 */
export function transferStats(): TransferStat[] {
  return (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((e) => ({
    name: new URL(e.name).pathname.replace(siteBase().pathname, ''),
    transfer: e.transferSize,
    decoded: e.decodedBodySize,
  }));
}

let workerChecked: Promise<void> | null = null;

/**
 * 网站升级后，页面可能还由旧版 Service Worker 控制，旧版不认识新的文件位置。
 * 用引擎前先检查一次更新，有新版就等它接手（最多 15 秒）。
 */
export function updateWorker(): Promise<void> {
  workerChecked ??= (async () => {
    const reg = await navigator.serviceWorker.getRegistration(siteBase().pathname);
    if (!reg) return;
    await reg.update().catch(() => {});
    if (!reg.installing && !reg.waiting) return;
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      setTimeout(resolve, 15000);
    });
  })();
  return workerChecked;
}

/**
 * Service Worker 解不了 brotli 文件时会发消息过来。引擎这时不会马上报错，而是要等很久才超时，
 * 所以页面收到消息就立刻放弃这次启动，改用 gzip 版。
 */
export function watchBrotliFailure(): { failed: Promise<never>; stop: () => void } {
  let stop = () => {};
  const failed = new Promise<never>((_, reject) => {
    const on = (e: MessageEvent) => {
      if (e.data?.type === 'doc-engine-brotli-failed') reject(new Error('service worker could not decode brotli'));
    };
    navigator.serviceWorker.addEventListener('message', on);
    navigator.serviceWorker.startMessages();
    stop = () => navigator.serviceWorker.removeEventListener('message', on);
  });
  failed.catch(() => {});
  return { failed, stop };
}
