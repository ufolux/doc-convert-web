import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { mergePdfs, splitPdf, getPageCount } from '../src/lib/pdf';

/** 生成一个 n 页的 PDF，每页宽度不同、写着“tag-页码”，方便验证顺序。 */
async function makePdf(tag: string, n: number, width = 300): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) {
    const page = doc.addPage([width + i, 400]);
    page.drawText(`${tag}-${i + 1}`, { x: 20, y: 350, size: 24, font });
  }
  return doc.save();
}

async function widths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => p.getWidth());
}

describe('mergePdfs', () => {
  it('按给定顺序合并所有页面', async () => {
    const a = await makePdf('A', 2, 100);
    const b = await makePdf('B', 3, 200);
    const out = await mergePdfs([
      { name: 'b.pdf', bytes: b },
      { name: 'a.pdf', bytes: a },
    ]);
    expect(await widths(out)).toEqual([200, 201, 202, 100, 101]);
  });
  it('无效文件给出可读的错误', async () => {
    await expect(mergePdfs([{ name: 'x.pdf', bytes: new TextEncoder().encode('hello') }])).rejects.toThrow(/x\.pdf/);
  });
});

describe('splitPdf', () => {
  it('每组输出一个文件，页序与组内一致', async () => {
    const src = await makePdf('S', 5, 100);
    const outs = await splitPdf(src, [[0, 1], [4], [3, 2]]);
    expect(outs).toHaveLength(3);
    expect(await widths(outs[0])).toEqual([100, 101]);
    expect(await widths(outs[1])).toEqual([104]);
    expect(await widths(outs[2])).toEqual([103, 102]);
    expect(await getPageCount(src)).toBe(5);
  });
  it('页码越界时报错', async () => {
    const src = await makePdf('S', 2);
    await expect(splitPdf(src, [[5]])).rejects.toThrow(/超出范围/);
  });
});
