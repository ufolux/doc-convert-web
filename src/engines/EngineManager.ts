/**
 * 管理按需下载的 LibreOffice 引擎：跨源隔离、带进度的下载、Cache Storage 缓存、清理。
 * 只有“Office 转 PDF”工具会加载这个模块。
 */
import { UserError } from '../converters/errors';
import type { MessageKey } from '../i18n';

export interface EngineFile {
  raw: number;
  gz: number;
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

async function openCache(version: string): Promise<Cache> {
  return caches.open(CACHE_PREFIX + version);
}

/** 删除旧版本引擎的缓存。 */
export async function removeOldVersions(version: string): Promise<void> {
  for (const key of await caches.keys()) {
    if (key.startsWith(CACHE_PREFIX) && key !== CACHE_PREFIX + version) await caches.delete(key);
  }
}

export async function clearEngineCache(): Promise<void> {
  for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX)) await caches.delete(key);
}

export async function cachedFiles(m: Manifest): Promise<Set<string>> {
  const cache = await openCache(m.version);
  const have = new Set<string>();
  for (const name of Object.keys(m.files)) {
    if (await cache.match(engineBase(m.version) + name + '.gz')) have.add(name);
  }
  return have;
}

export interface DownloadProgress {
  /** 已下载的压缩后字节数。 */
  loaded: number;
  total: number;
  file: string;
}

/** 下载还没缓存的文件（.gz），边下边存进 Cache Storage，并汇报进度。 */
export async function downloadFiles(m: Manifest, names: string[], onProgress: (p: DownloadProgress) => void): Promise<void> {
  const cache = await openCache(m.version);
  const have = await cachedFiles(m);
  const todo = names.filter((n) => !have.has(n));
  const total = todo.reduce((s, n) => s + m.files[n].gz, 0);
  let loaded = 0;
  for (const name of todo) {
    const url = engineBase(m.version) + name + '.gz';
    const size = m.files[name].gz;
    const base = loaded;
    const blob = await fetchInChunks(url, size, (n) => {
      loaded = base + n;
      onProgress({ loaded, total, file: name });
    });
    if (blob.size !== size) throw new UserError('engine.incomplete', { name });
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': 'application/gzip' } }));
    loaded = base + size;
  }
  await removeOldVersions(m.version);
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
  const cache = await openCache(m.version);
  const res = await cache.match(engineBase(m.version) + name + '.gz');
  if (!res?.body) throw new UserError('engine.notCached', { name });
  const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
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
