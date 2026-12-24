// @vitest-environment happy-dom
/**
 * 界面接线测试：在模拟 DOM 里走一遍合并和拆分，确认按钮、排序和下载都接上了。
 * pdf.js 的渲染在这里被替换掉（happy-dom 没有 canvas 和 worker），PDF 处理用的是真实的 pdf-lib。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';

vi.mock('../src/lib/render', () => ({
  openDoc: async (bytes: ArrayBuffer) => {
    const d = await PDFDocument.load(bytes);
    return { numPages: d.getPageCount(), loadingTask: { destroy: async () => {} } };
  },
  renderThumb: async () => document.createElement('canvas'),
  closeDoc: async () => {},
}));

const saved: { blob: Blob; name: string }[] = [];
vi.mock('../src/lib/download', async (orig) => ({
  ...(await orig<typeof import('../src/lib/download')>()),
  saveBlob: (blob: Blob, name: string) => saved.push({ blob, name }),
}));

async function makePdf(widths: number[]): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  widths.forEach((w) => doc.addPage([w, 400]));
  return (await doc.save()) as Uint8Array<ArrayBuffer>;
}
const widthsOf = async (b: ArrayBuffer | Uint8Array) =>
  (await PDFDocument.load(b)).getPages().map((p) => p.getWidth());

const flush = () => new Promise((r) => setTimeout(r, 30));
async function until(cond: () => boolean, ms = 3000) {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('等待超时');
    await flush();
  }
}

function setFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

beforeAll(async () => {
  const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  await import('../src/main');
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

describe('合并界面', () => {
  it('添加两个文件、调整顺序后合并下载', async () => {
    const a = new File([await makePdf([100, 101])], 'a.pdf', { type: 'application/pdf' });
    const b = new File([await makePdf([200])], 'b.pdf', { type: 'application/pdf' });
    const run = $<HTMLButtonElement>('merge-run');
    expect(run.disabled).toBe(true);

    setFiles($('merge-input'), [a, b]);
    await until(() => $('merge-summary').textContent === '2 个文件，共 3 页');
    expect(run.disabled).toBe(false);

    // 把 b 前移到第一位
    const cards = document.querySelectorAll('#merge-list .file-card');
    (cards[1].querySelector('button[title="前移"]') as HTMLButtonElement).click();
    const names = [...document.querySelectorAll('#merge-list .name')].map((n) => n.textContent);
    expect(names).toEqual(['b.pdf', 'a.pdf']);

    run.click();
    await until(() => saved.length === 1);
    expect(saved[0].name).toBe('b_合并.pdf');
    expect(await widthsOf(await saved[0].blob.arrayBuffer())).toEqual([200, 100, 101]);
  });
});

describe('拆分界面', () => {
  it('按范围拆成多份并打包', async () => {
    saved.length = 0;
    const f = new File([await makePdf([10, 11, 12, 13, 14])], 'doc.pdf', { type: 'application/pdf' });
    setFiles($('split-input'), [f]);
    await until(() => !$('split-body').hidden);
    expect(document.querySelectorAll('#split-pages .page')).toHaveLength(5);

    const input = $<HTMLInputElement>('split-ranges');
    input.value = '1-2, 9';
    input.dispatchEvent(new Event('input'));
    expect($('split-preview').classList.contains('bad')).toBe(true);
    expect($<HTMLButtonElement>('split-run').disabled).toBe(true);

    input.value = '1-2, 5, 3-';
    input.dispatchEvent(new Event('input'));
    expect($('split-preview').textContent).toContain('将生成 3 个文件');

    $<HTMLButtonElement>('split-run').click();
    await until(() => saved.length === 1);
    expect(saved[0].name).toBe('doc_拆分.zip');
    const zip = await JSZip.loadAsync(await saved[0].blob.arrayBuffer());
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual(['doc_1_第1-2页.pdf', 'doc_2_第5页.pdf', 'doc_3_第3-5页.pdf']);
    expect(await widthsOf(await zip.file('doc_3_第3-5页.pdf')!.async('uint8array'))).toEqual([12, 13, 14]);
    expect(document.querySelectorAll('#split-results a')).toHaveLength(3);
  });

  it('点缩略图选页，合成一个文件', async () => {
    saved.length = 0;
    // 第 4 页已在 3-5 里，再点一次就是取消选择
    (document.querySelector('#split-pages .page[data-page="3"]') as HTMLElement).click();
    expect($<HTMLInputElement>('split-ranges').value).toBe('1-2, 5, 3, 5');
    $<HTMLInputElement>('split-ranges').value = '';
    $('split-ranges').dispatchEvent(new Event('input'));
    for (const p of [4, 0]) (document.querySelector(`#split-pages .page[data-page="${p}"]`) as HTMLElement).click();
    expect($<HTMLInputElement>('split-ranges').value).toBe('5, 1');
    $<HTMLInputElement>('split-together').click();
    $<HTMLButtonElement>('split-run').click();
    await until(() => saved.length === 1);
    expect(saved[0].name).toBe('doc_1_第5,1页.pdf');
    expect(await widthsOf(await saved[0].blob.arrayBuffer())).toEqual([14, 10]);
  });

  it('每页一个文件', async () => {
    saved.length = 0;
    const each = document.querySelector<HTMLInputElement>('input[name="mode"][value="each"]')!;
    each.click();
    expect($('split-preview').textContent).toContain('将生成 5 个文件');
    $<HTMLButtonElement>('split-run').click();
    await until(() => saved.length === 1);
    const zip = await JSZip.loadAsync(await saved[0].blob.arrayBuffer());
    expect(Object.keys(zip.files)).toHaveLength(5);
  });
});
