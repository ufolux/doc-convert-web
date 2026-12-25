import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { OFFICE_EXT } from '../src/engines/office';
import { pickFonts, readDocText, utf16Runs, type Coverage } from '../src/engines/fonts';

async function docx(body: string, extra: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  for (const [k, v] of Object.entries(extra)) zip.file(k, v);
  return zip.generateAsync({ type: 'arraybuffer' });
}
const para = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;

/** 构建产物里真实的字符覆盖表（npm run build:engine 生成）；没有时用一份手写的小表。 */
function loadCoverage(): Coverage {
  const dir = 'dist/engine';
  const ver = existsSync(dir) ? readdirSync(dir).find((d) => existsSync(`${dir}/${d}/coverage.json`)) : undefined;
  if (ver) {
    const j = JSON.parse(readFileSync(`${dir}/${ver}/coverage.json`, 'utf8'));
    const d = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
    return { bundled: d(j.bundled), fonts: j.fonts.map((f: { file: string; lang: string; bits: string }) => ({ ...f, bits: d(f.bits) })) };
  }
  const bits = (...ranges: [number, number][]) => {
    const b = new Uint8Array(8192);
    for (const [a, z] of ranges) for (let c = a; c <= z; c++) b[c >> 3] |= 1 << (c & 7);
    return b;
  };
  const cjk: [number, number][] = [[0x3000, 0x30ff], [0x4e00, 0x9fff], [0xff00, 0xffef]];
  return {
    bundled: bits([0, 0x24f], [0x370, 0x52f], [0x590, 0x6ff], [0x900, 0x97f]),
    fonts: [
      { file: 'NotoSansThai-Regular.ttf', lang: 'th', bits: bits([0xe00, 0xe7f]) },
      { file: 'NotoSansBengali-Regular.ttf', lang: 'bn', bits: bits([0x980, 0x9ff]) },
      { file: 'NotoSansSC-Regular.otf', lang: 'zh-Hans', bits: bits(...cjk) },
      { file: 'NotoSansTC-Regular.otf', lang: 'zh-Hant', bits: bits(...cjk) },
      { file: 'NotoSansJP-Regular.otf', lang: 'ja', bits: bits(...cjk) },
      { file: 'NotoSansKR-Regular.otf', lang: 'ko', bits: bits(...cjk, [0x1100, 0x11ff], [0x3130, 0x318f], [0xac00, 0xd7af]) },
    ],
  };
}
const cov = loadCoverage();
const fontsFor = async (buf: ArrayBuffer) => pickFonts(await readDocText(buf), cov);

describe('按文档挑字体', () => {
  it('只有拉丁、俄文、阿拉伯文时不下载字体（引擎自带）', async () => {
    expect(await fontsFor(await docx(para('Hello Привет مرحبا')))).toEqual([]);
  });
  it('字体名、字体表和样式里的中文不算', async () => {
    const buf = await docx('<w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/></w:rPr><w:t>Hello</w:t></w:r></w:p>', {
      'word/fontTable.xml': '<w:fonts><w:font w:name="宋体"/></w:fonts>',
      'word/styles.xml': '<w:styles><w:rFonts w:eastAsia="宋体"/></w:styles>',
    });
    expect(await fontsFor(buf)).toEqual([]);
  });
  it('简体中文、繁体（按语言标注）、日文、韩文各用自己的字体', async () => {
    expect(await fontsFor(await docx(para('季度报告')))).toEqual(['NotoSansSC-Regular.otf']);
    const tw = await docx(para('季度報告'), { 'word/styles.xml': '<w:styles><w:lang w:val="en-US" w:eastAsia="zh-TW"/></w:styles>' });
    expect(await fontsFor(tw)).toEqual(['NotoSansTC-Regular.otf']);
    // 没有语言标注时按繁体字形判断
    expect(await fontsFor(await docx(para('這是繁體中文的會議報告')))).toEqual(['NotoSansTC-Regular.otf']);
    expect(await fontsFor(await docx(para('四半期の報告です')))).toEqual(['NotoSansJP-Regular.otf']);
    expect(await fontsFor(await docx(para('분기 보고서')))).toEqual(['NotoSansKR-Regular.otf']);
  });
  it('泰文只下泰文字体；泰文加中文时两种都下', async () => {
    expect(await fontsFor(await docx(para('สวัสดีครับ')))).toEqual(['NotoSansThai-Regular.ttf']);
    expect((await fontsFor(await docx(para('สวัสดี 你好')))).sort()).toEqual(['NotoSansSC-Regular.otf', 'NotoSansThai-Regular.ttf']);
  });
  it('Excel 的共享字符串和数字实体也能读到', async () => {
    const zip = new JSZip();
    zip.file('xl/sharedStrings.xml', '<sst><si><t>&#xBD84;&#xAE30;</t></si></sst>');
    expect(await fontsFor(await zip.generateAsync({ type: 'arraybuffer' }))).toEqual(['NotoSansKR-Regular.otf']);
  });
  it('RTF 按 \\u 转义和 \\lang 判断', async () => {
    const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    expect(await fontsFor(enc('{\\rtf1 Hello}'))).toEqual([]);
    expect(await fontsFor(enc('{\\rtf1 \\u23395?\\u24230?}'))).toEqual(['NotoSansSC-Regular.otf']);
    expect(await fontsFor(enc('{\\rtf1\\deflangfe1041 \\u23395?\\u24230?}'))).toEqual(['NotoSansJP-Regular.otf']);
  });
});

describe('二进制里找 UTF-16 文字', () => {
  const utf16 = (s: string) => {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) {
      b[i * 2] = s.charCodeAt(i) & 0xff;
      b[i * 2 + 1] = s.charCodeAt(i) >> 8;
    }
    return b;
  };
  it('能从夹杂的二进制数据里找到文字', () => {
    const data = new Uint8Array([1, 2, 3, ...utf16('ภาษาไทย'), 0, 0, 7, ...utf16('销售报告的数据'), 0, 0]);
    const text = utf16Runs(data);
    expect(text).toContain('ภาษาไทย');
    expect(text).toContain('销售报告的数据');
  });
  it('随机数据（比如压缩过的图片）不会被当成中日韩文字', () => {
    let seed = 42;
    const rnd = new Uint8Array(4 * 1024 * 1024).map(() => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff);
    const text = utf16Runs(rnd);
    expect(pickFonts({ text, langs: [] }, cov).filter((f) => /SC|TC|JP|KR/.test(f))).toEqual([]);
  });
});

describe('OFFICE_EXT', () => {
  it('识别常见格式', () => {
    for (const n of ['a.docx', 'b.DOC', 'c.xlsx', 'd.pptx', 'e.odt', 'f.rtf']) expect(OFFICE_EXT.test(n)).toBe(true);
    for (const n of ['a.pdf', 'b.txt', 'c.docx.zip']) expect(OFFICE_EXT.test(n)).toBe(false);
  });
});
