/// <reference lib="webworker" />
import { ops, type Request, type Response } from './ops';
import { UserError } from '../converters/errors';

declare const self: DedicatedWorkerGlobalScope;

/** 找出结果里可以“转移”而不是复制的二进制缓冲区。 */
function transferables(v: unknown, out: Transferable[] = []): Transferable[] {
  if (v instanceof ArrayBuffer) out.push(v);
  else if (ArrayBuffer.isView(v) && v.buffer instanceof ArrayBuffer && v.byteOffset === 0 && v.byteLength === v.buffer.byteLength) out.push(v.buffer);
  else if (Array.isArray(v)) v.forEach((x) => transferables(x, out));
  return [...new Set(out)];
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, op, args } = e.data;
  let res: Response;
  try {
    const fn = ops[op] as (...a: unknown[]) => Promise<unknown>;
    const result = await fn(...args);
    res = { id, ok: true, result };
    self.postMessage(res, transferables(result));
  } catch (err) {
    res = {
      id,
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof UserError ? { key: err.key, params: err.params } : {}),
    };
    self.postMessage(res);
  }
};
