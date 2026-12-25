import { PDFDocument } from 'pdf-lib';
import { UserError } from './errors';

export class PdfError extends UserError {}

async function load(bytes: ArrayBuffer | Uint8Array, name = '文件'): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/encrypt/i.test(msg)) {
      throw new PdfError(`“${name}”设置了密码或加密，暂时无法处理`);
    }
    throw new PdfError(`“${name}”不是有效的 PDF 文件，或文件已损坏`);
  }
}

export async function getPageCount(bytes: ArrayBuffer | Uint8Array, name?: string): Promise<number> {
  return (await load(bytes, name)).getPageCount();
}

export interface MergeInput {
  name: string;
  bytes: ArrayBuffer | Uint8Array;
}

/** 按给定顺序把多个 PDF 合并成一个。 */
export async function mergePdfs(inputs: MergeInput[]): Promise<Uint8Array> {
  if (inputs.length === 0) throw new PdfError('请至少添加一个 PDF');
  const out = await PDFDocument.create();
  for (const input of inputs) {
    const src = await load(input.bytes, input.name);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  out.setProducer('doc-convert-web');
  out.setCreator('doc-convert-web');
  return out.save();
}

/** 按页码分组拆分，每组生成一个 PDF。页码从 0 开始。 */
export async function splitPdf(
  bytes: ArrayBuffer | Uint8Array,
  groups: number[][],
  name?: string,
): Promise<Uint8Array[]> {
  const src = await load(bytes, name);
  const count = src.getPageCount();
  const results: Uint8Array[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    for (const i of group) {
      if (i < 0 || i >= count) throw new PdfError(`页码 ${i + 1} 超出范围（共 ${count} 页）`);
    }
    const out = await PDFDocument.create();
    const pages = await out.copyPages(src, group);
    pages.forEach((p) => out.addPage(p));
    out.setProducer('doc-convert-web');
    out.setCreator('doc-convert-web');
    results.push(await out.save());
  }
  return results;
}
