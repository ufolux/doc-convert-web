import { PDFDocument, degrees } from 'pdf-lib';
import { PdfError } from './pdf';
import { normalizeAngle } from './angle';

export interface PageOp {
  /** 原文档里的页码，从 0 开始。 */
  index: number;
  /** 在原有旋转基础上再转的角度，90 的倍数，正数为顺时针。 */
  rotate: number;
}

export { normalizeAngle };

/** 按 ops 的顺序生成新文档：没出现在 ops 里的页被删除，rotate 叠加到原有旋转上。 */
export async function organizePdf(bytes: ArrayBuffer | Uint8Array, ops: PageOp[], name = ''): Promise<Uint8Array> {
  if (ops.length === 0) throw new PdfError('err.keepOnePage');
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new PdfError(/encrypt/i.test(msg) ? 'err.pdfLocked' : 'err.pdfInvalid', { name });
  }
  const count = src.getPageCount();
  for (const op of ops) {
    if (op.index < 0 || op.index >= count) throw new PdfError('err.pageOutOfRange', { page: op.index + 1, count });
  }
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, ops.map((o) => o.index));
  pages.forEach((page, i) => {
    const extra = normalizeAngle(ops[i].rotate);
    if (extra) page.setRotation(degrees(normalizeAngle(page.getRotation().angle + extra)));
    out.addPage(page);
  });
  out.setProducer('doc-convert-web');
  out.setCreator('doc-convert-web');
  return out.save();
}
