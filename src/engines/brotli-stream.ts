/**
 * 用 brotli-dec-wasm 的流式解码器做一个 TransformStream。页面和 Service Worker 共用这段代码
 * （Service Worker 用的是构建时单独打包的版本，见 scripts/build-engine.mjs）。
 */
import type { DecompressStream as Dec } from 'brotli-dec-wasm/web';

export interface BrotliWasm {
  DecompressStream: new () => Dec;
}

// 解码器返回码：1 解完，2 还要更多输入，3 输出缓冲满了、要再调一次
const SUCCESS = 1;
const NEEDS_INPUT = 2;
const NEEDS_OUTPUT = 3;
const OUT = 1 << 20;

export function brotliTransform(lib: BrotliWasm): TransformStream<Uint8Array, Uint8Array> {
  const dec = new lib.DecompressStream();
  let code = NEEDS_INPUT;
  return new TransformStream({
    transform(chunk, controller) {
      let offset = 0;
      do {
        const r = dec.decompress(offset ? chunk.subarray(offset) : chunk, OUT);
        code = r.code;
        offset += r.input_offset;
        const buf = r.buf;
        r.free();
        if (buf.length) controller.enqueue(buf);
      } while (code === NEEDS_OUTPUT);
      if (code !== NEEDS_INPUT && code !== SUCCESS) throw new Error(`brotli decode error ${code}`);
    },
    flush() {
      dec.free();
      if (code !== SUCCESS) throw new Error('brotli stream truncated');
    },
  });
}
