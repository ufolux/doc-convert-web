// Service Worker 里用的 brotli 解码器入口，由 scripts/build-engine.mjs 打包成 dist/brotli-dec.js（挂在 self.BrotliDec 上）
import { initSync, DecompressStream } from 'brotli-dec-wasm/web';
import { brotliTransform } from '../../src/engines/brotli-stream';

export function init(bytes: ArrayBuffer): void {
  initSync({ module: bytes });
}

export function transform(): TransformStream<Uint8Array, Uint8Array> {
  return brotliTransform({ DecompressStream });
}
