import { UserError } from '../converters/errors';
import type { Ops, OpName, Request, Response } from './ops';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./convert.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<Response>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(e.data.key ? new UserError(e.data.key, e.data.params) : new Error(e.data.message));
  };
  worker.onerror = (e) => {
    const err = e.message ? new Error(e.message) : new UserError('common.workerCrashed');
    pending.forEach((p) => p.reject(err));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/**
 * 在后台 Worker 里执行转换，页面不会卡住。
 * transfer 里的缓冲区会转移给 Worker，调用后在主线程里不能再用。
 */
export function runInWorker<K extends OpName>(
  op: K,
  args: Parameters<Ops[K]>,
  transfer: Transferable[] = [],
): Promise<Awaited<ReturnType<Ops[K]>>> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    const req: Request = { id, op, args };
    getWorker().postMessage(req, transfer);
  });
}
