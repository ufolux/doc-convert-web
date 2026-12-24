import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfjsDoc = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;

/** pdf.js 会转移（detach）传入的 buffer，所以总是传一份拷贝。 */
export function openDoc(bytes: ArrayBuffer | Uint8Array): Promise<PdfjsDoc> {
  const copy = new Uint8Array(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).slice();
  return pdfjs.getDocument({ data: copy }).promise;
}

/** 把某一页画成缩略图，返回 canvas。pageIndex 从 0 开始。 */
export async function renderThumb(doc: PdfjsDoc, pageIndex: number, width = 140): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageIndex + 1);
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const scale = (width / base.width) * dpr;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${Math.round(viewport.height / dpr)}px`;
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return canvas;
}

/** 释放文档占用的内存和 worker 资源。 */
export function closeDoc(doc: PdfjsDoc): Promise<void> {
  return doc.loadingTask.destroy();
}
