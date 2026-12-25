import { PDFDocument } from 'pdf-lib';
import { UserError } from './errors';

/** 常用纸张尺寸，单位是 PDF 点（1/72 英寸）。 */
export const PAGE_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792],
  a5: [419.53, 595.28],
} as const;

export type PageSizeKey = keyof typeof PAGE_SIZES | 'fit';
export type Orientation = 'auto' | 'portrait' | 'landscape';

export interface LayoutOptions {
  pageSize: PageSizeKey;
  orientation: Orientation;
  /** 页边距，单位是点。 */
  margin: number;
}

export interface Layout {
  pageWidth: number;
  pageHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 计算一张图片在页面上的位置。
 * - fit：页面就是图片大小（按 96 DPI 换算成点）加上边距
 * - 其他：图片等比缩放放进页面可用区域并居中，不放大小图
 */
export function layoutImage(imgW: number, imgH: number, opts: LayoutOptions): Layout {
  if (imgW <= 0 || imgH <= 0) throw new UserError('err.imageSize');
  const m = Math.max(0, opts.margin);
  if (opts.pageSize === 'fit') {
    const w = (imgW * 72) / 96;
    const h = (imgH * 72) / 96;
    return { pageWidth: w + 2 * m, pageHeight: h + 2 * m, x: m, y: m, width: w, height: h };
  }
  let [pw, ph]: number[] = [...PAGE_SIZES[opts.pageSize]];
  const landscape = opts.orientation === 'landscape' || (opts.orientation === 'auto' && imgW > imgH);
  if (landscape) [pw, ph] = [ph, pw];
  const aw = pw - 2 * m;
  const ah = ph - 2 * m;
  if (aw <= 0 || ah <= 0) throw new UserError('err.marginTooLarge');
  const nat = { w: (imgW * 72) / 96, h: (imgH * 72) / 96 };
  const scale = Math.min(aw / nat.w, ah / nat.h, 1);
  const width = nat.w * scale;
  const height = nat.h * scale;
  return { pageWidth: pw, pageHeight: ph, x: (pw - width) / 2, y: (ph - height) / 2, width, height };
}

export interface ImageInput {
  name: string;
  bytes: Uint8Array | ArrayBuffer;
  /** 只支持 PDF 能直接嵌入的两种格式；其他格式先在浏览器里转成 PNG 或 JPEG。 */
  kind: 'jpeg' | 'png';
  width: number;
  height: number;
}

export async function imagesToPdf(images: ImageInput[], opts: LayoutOptions): Promise<Uint8Array> {
  if (images.length === 0) throw new UserError('err.noImages');
  const doc = await PDFDocument.create();
  for (const img of images) {
    let embedded;
    try {
      embedded = img.kind === 'jpeg' ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes);
    } catch {
      throw new UserError('err.imageBroken', { name: img.name });
    }
    const l = layoutImage(img.width, img.height, opts);
    const page = doc.addPage([l.pageWidth, l.pageHeight]);
    page.drawImage(embedded, { x: l.x, y: l.y, width: l.width, height: l.height });
  }
  doc.setProducer('doc-convert-web');
  doc.setCreator('doc-convert-web');
  return doc.save();
}

export { jpegOrientation, sniffImage } from './image-info';
