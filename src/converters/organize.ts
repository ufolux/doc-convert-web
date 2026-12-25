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
export async function organizePdf(bytes: ArrayBuffer | Uint8Array, ops: PageOp[], name = '文件'): Promise<Uint8Array> {
  if (ops.length === 0) throw new PdfError('至少要保留一页');
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new PdfError(/encrypt/i.test(msg) ? `“${name}”设置了密码或加密，暂时无法处理` : `“${name}”不是有效的 PDF 文件，或文件已损坏`);
  }
  const count = src.getPageCount();
  for (const op of ops) {
    if (op.index < 0 || op.index >= count) throw new PdfError(`页码 ${op.index + 1} 超出范围（共 ${count} 页）`);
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
