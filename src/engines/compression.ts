/**
 * 引擎文件的压缩格式。服务器上每个大文件都有 brotli（.br，小约 37%）和 gzip（.gz）两份。
 *
 * - 浏览器自带 brotli 解压（Safari 18.4+、Firefox 147+）时直接用。
 * - 不带的（目前的 Chrome、Edge）加载一个约 100 KB 的 WebAssembly 解码器，先解一小段已知数据自检。
 * - 解码器加载失败、自检不过，或者之前用 brotli 出过错，就改用 gzip，所有浏览器都能解。
 */
import { brotliTransform, type BrotliWasm } from './brotli-stream';

export type Format = 'br' | 'gz';

const NO_BROTLI = 'doc-engine-no-brotli';
// "doc-convert-web brotli check" 的 brotli 压缩结果
const CHECK = new Uint8Array([27, 27, 0, 248, 197, 109, 108, 93, 199, 241, 30, 171, 17, 4, 66, 4, 85, 41, 3, 149, 35, 205, 72, 7, 131, 242, 75, 208, 250, 166, 1]);

export function nativeBrotli(): boolean {
  try {
    new DecompressionStream('brotli' as CompressionFormat);
    return true;
  } catch {
    return false;
  }
}

let wasm: Promise<BrotliWasm | null> | null = null;

function loadWasm(): Promise<BrotliWasm | null> {
  wasm ??= (async () => {
    try {
      const [lib, url] = await Promise.all([import('brotli-dec-wasm/web'), import('brotli-dec-wasm/web/bg.wasm?url')]);
      await lib.default({ module_or_path: url.default });
      const out = await new Response(new Blob([CHECK]).stream().pipeThrough(brotliTransform(lib))).text();
      if (out !== 'doc-convert-web brotli check') throw new Error('self-check failed');
      return lib;
    } catch (e) {
      console.warn('brotli decoder unavailable, using gzip', e);
      return null;
    }
  })();
  return wasm;
}

/** 这次下载用哪种格式。 */
export async function preferredFormat(): Promise<Format> {
  if (localStorage.getItem(NO_BROTLI)) return 'gz';
  if (nativeBrotli()) return 'br';
  return (await loadWasm()) ? 'br' : 'gz';
}

/** brotli 出过错：以后在这个浏览器里只用 gzip。 */
export function disableBrotli(): void {
  localStorage.setItem(NO_BROTLI, '1');
}

export async function decompress(body: ReadableStream<Uint8Array<ArrayBuffer>>, format: Format): Promise<Uint8Array> {
  let out: ReadableStream<Uint8Array>;
  if (format === 'gz') out = body.pipeThrough(new DecompressionStream('gzip'));
  else if (nativeBrotli()) out = body.pipeThrough(new DecompressionStream('brotli' as CompressionFormat));
  else {
    const lib = await loadWasm();
    if (!lib) throw new Error('brotli decoder unavailable');
    out = body.pipeThrough(brotliTransform(lib));
  }
  return new Uint8Array(await new Response(out).arrayBuffer());
}
