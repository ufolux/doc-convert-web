import type { PDFDocumentProxy } from 'pdfjs-dist';

export type PdfjsDoc = PDFDocumentProxy;

// 用 legacy 版本：新版 pdf.js 依赖最新的浏览器特性，在稍旧的浏览器里会直接打不开 PDF
let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
/** pdf.js 约 400 KB，等用户真的选了文件才加载。 */
function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  pdfjsPromise ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]).then(
    ([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    },
  );
  return pdfjsPromise;
}

/** pdf.js 会转移（detach）传入的 buffer，所以总是传一份拷贝。 */
export async function openDoc(bytes: ArrayBuffer | Uint8Array): Promise<PdfjsDoc> {
  const pdfjs = await loadPdfjs();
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
