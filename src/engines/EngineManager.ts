/**
 * 管理按需下载的 LibreOffice 引擎：跨源隔离、带进度的下载、Cache Storage 缓存、清理。
 * 只有“Office 转 PDF”工具会加载这个模块。
 */

export interface EngineFile {
  raw: number;
  gz: number;
}

export interface Manifest {
  version: string;
  engine: string;
  files: Record<string, EngineFile>;
}

export const FONT_FILE = 'NotoSansSC-Regular.otf';
export const CORE_FILES = ['soffice.wasm', 'soffice.data'];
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
  if (!cur.ok) throw new Error('转换引擎还没有部署');
  const { version } = (await cur.json()) as { version: string };
  const res = await fetch(new URL('manifest.json', engineBase(version)));
  if (!res.ok) throw new Error('转换引擎清单读取失败');
  return res.json();
}

export function supportsEngine(): string | null {
  if (!('serviceWorker' in navigator)) return '这个浏览器不支持 Service Worker，无法运行转换引擎';
  if (typeof DecompressionStream === 'undefined') return '这个浏览器版本太旧，请更新到最新版 Chrome、Edge、Safari 或 Firefox';
  if (typeof WebAssembly === 'undefined') return '这个浏览器不支持 WebAssembly';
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
    throw new Error('无法启用跨源隔离。请确认没有在隐私模式或禁用了 Service Worker 的浏览器里打开');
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
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error(`下载 ${name} 失败（${res.status}）`);
    const [forCache, forCount] = res.body.tee();
    const put = cache.put(url, new Response(forCache, { headers: { 'Content-Type': 'application/gzip' } }));
    const reader = forCount.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.byteLength;
      onProgress({ loaded, total, file: name });
    }
    await put;
  }
  await removeOldVersions(m.version);
}

/** 从缓存读出一个文件并解压。 */
export async function readCachedFile(m: Manifest, name: string): Promise<Uint8Array> {
  const cache = await openCache(m.version);
  const res = await cache.match(engineBase(m.version) + name + '.gz');
  if (!res?.body) throw new Error(`${name} 不在缓存里`);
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
