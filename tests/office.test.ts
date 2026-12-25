import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { hasCjk, OFFICE_EXT } from '../src/engines/office';

async function docx(body: string, extra: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  for (const [k, v] of Object.entries(extra)) zip.file(k, v);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('hasCjk', () => {
  it('正文里有中文时返回 true', async () => {
    expect(await hasCjk(await docx('<w:p><w:r><w:t>季度报告</w:t></w:r></w:p>'))).toBe(true);
  });
  it('只有字体名之类的属性或字体表里有中文时返回 false', async () => {
    const buf = await docx('<w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/></w:rPr><w:t>Hello</w:t></w:r></w:p>', {
      'word/fontTable.xml': '<w:fonts><w:font w:name="宋体"/></w:fonts>',
      'word/styles.xml': '<w:styles><w:rFonts w:eastAsia="宋体"/></w:styles>',
    });
    expect(await hasCjk(buf)).toBe(false);
  });
  it('Excel 的共享字符串里有中文', async () => {
    const zip = new JSZip();
    zip.file('xl/sharedStrings.xml', '<sst><si><t>产品</t></si></sst>');
    expect(await hasCjk(await zip.generateAsync({ type: 'arraybuffer' }))).toBe(true);
  });
  it('旧版二进制格式拿不准时返回 true，RTF 按转义判断', async () => {
    expect(await hasCjk(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]).buffer)).toBe(true);
    expect(await hasCjk(new TextEncoder().encode('{\\rtf1 Hello}').buffer)).toBe(false);
    expect(await hasCjk(new TextEncoder().encode('{\\rtf1 \\u23395?\\u24230?}').buffer)).toBe(true);
  });
  it('OFFICE_EXT 识别常见格式', () => {
    for (const n of ['a.docx', 'b.DOC', 'c.xlsx', 'd.pptx', 'e.odt', 'f.rtf']) expect(OFFICE_EXT.test(n)).toBe(true);
    for (const n of ['a.pdf', 'b.txt', 'c.docx.zip']) expect(OFFICE_EXT.test(n)).toBe(false);
  });
});
