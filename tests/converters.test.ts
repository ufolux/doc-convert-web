import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { organizePdf, normalizeAngle } from '../src/converters/organize';
import { imagesToPdf, layoutImage, jpegOrientation, sniffImage } from '../src/converters/images';
import { parseCsv, toCsv, detectDelimiter, inferCell, cellToString, decodeText } from '../src/converters/csv';
import { csvToXlsx, readWorkbook, sheetToCsv, safeSheetName } from '../src/converters/sheets';
import { docxToHtml } from '../src/converters/word';
import { makePdf, makePng, makeDocx } from './helpers';

const info = async (b: Uint8Array) =>
  (await PDFDocument.load(b)).getPages().map((p) => [Math.round(p.getWidth()), p.getRotation().angle]);

describe('organizePdf', () => {
  it('按新顺序保留页面、删除未列出的页、叠加旋转', async () => {
    const src = await makePdf('O', 4, 100);
    const out = await organizePdf(src, [
      { index: 3, rotate: 90 },
      { index: 0, rotate: 0 },
      { index: 2, rotate: -90 },
    ]);
    expect(await info(out)).toEqual([[103, 90], [100, 0], [102, 270]]);
  });
  it('原本已旋转的页继续叠加', async () => {
    const doc = await PDFDocument.load(await makePdf('R', 1, 100));
    const { degrees } = await import('pdf-lib');
    doc.getPage(0).setRotation(degrees(270));
    const out = await organizePdf(await doc.save(), [{ index: 0, rotate: 180 }]);
    expect(await info(out)).toEqual([[100, 90]]);
  });
  it('一页都不保留时报错', async () => {
    await expect(organizePdf(await makePdf('E', 1), [])).rejects.toThrow(/err.keepOnePage/);
  });
  it('normalizeAngle', () => {
    expect([0, 90, -90, 360, 450, -180].map(normalizeAngle)).toEqual([0, 90, 270, 0, 90, 180]);
  });
});

describe('图片转 PDF', () => {
  it('layoutImage：A4 竖版里等比缩小并居中', () => {
    const l = layoutImage(2000, 1000, { pageSize: 'a4', orientation: 'portrait', margin: 20 });
    expect(l.pageWidth).toBeCloseTo(595.28);
    expect(l.width).toBeCloseTo(595.28 - 40);
    expect(l.height).toBeCloseTo((595.28 - 40) / 2);
    expect(l.y).toBeCloseTo((841.89 - l.height) / 2);
  });
  it('layoutImage：auto 方向下横图用横版，小图不放大', () => {
    const l = layoutImage(400, 300, { pageSize: 'a4', orientation: 'auto', margin: 0 });
    expect(l.pageWidth).toBeCloseTo(841.89);
    expect(l.width).toBeCloseTo(300);
  });
  it('layoutImage：fit 让页面和图片一样大', () => {
    const l = layoutImage(960, 480, { pageSize: 'fit', orientation: 'auto', margin: 10 });
    expect([l.pageWidth, l.pageHeight, l.x, l.width]).toEqual([740, 380, 10, 720]);
  });
  it('把 PNG 生成为多页 PDF', async () => {
    const png = makePng(64, 32);
    expect(sniffImage(png)).toBe('png');
    const out = await imagesToPdf(
      [
        { name: 'a.png', bytes: png, kind: 'png', width: 64, height: 32 },
        { name: 'b.png', bytes: makePng(20, 40), kind: 'png', width: 20, height: 40 },
      ],
      { pageSize: 'fit', orientation: 'auto', margin: 0 },
    );
    expect(await info(out)).toEqual([[48, 0], [15, 0]]);
  });
  it('图片损坏时给出可读错误', async () => {
    await expect(
      imagesToPdf([{ name: 'bad.png', bytes: new Uint8Array([1, 2, 3]), kind: 'png', width: 1, height: 1 }], {
        pageSize: 'a4', orientation: 'auto', margin: 0,
      }),
    ).rejects.toThrow(/bad\.png/);
  });
  it('jpegOrientation 读出 EXIF 方向', () => {
    // SOI + APP1(Exif, big-endian TIFF, 1 个 IFD 项：Orientation=6)
    const app1 = [
      0x45, 0x78, 0x69, 0x66, 0, 0,
      0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,
      0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0,
      0, 0, 0, 0,
    ];
    const len = app1.length + 2;
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...app1, 0xff, 0xda, 0, 2]);
    expect(jpegOrientation(jpg)).toBe(6);
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(sniffImage(jpg)).toBe('jpeg');
  });
});

describe('CSV', () => {
  it('解析引号、引号里的逗号和换行、"" 转义', () => {
    const text = 'name,note\r\n"张三","你好, 世界"\r\n李四,"第一行\n第二行"\r\n"引""号",x\r\n';
    expect(parseCsv(text)).toEqual([
      ['name', 'note'],
      ['张三', '你好, 世界'],
      ['李四', '第一行\n第二行'],
      ['引"号', 'x'],
    ]);
  });
  it('自动识别分号和制表符', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(parseCsv('\ufeffa;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('生成 CSV 时只给需要的字段加引号，往返一致', () => {
    const rows = [['a', 'b,c', 'd"e', '换\n行', ' 空格 ']];
    const csv = toCsv(rows);
    expect(csv).toBe('a,"b,c","d""e","换\n行"," 空格 "');
    expect(parseCsv(csv)).toEqual(rows);
  });
  it('inferCell 识别数字但保留前导零和长数字', () => {
    expect(inferCell('42')).toBe(42);
    expect(inferCell('-3.5')).toBe(-3.5);
    expect(inferCell('007')).toBe('007');
    expect(inferCell('110101199003077777')).toBe('110101199003077777');
    expect(inferCell('1,000')).toBe('1,000');
    expect(inferCell('true')).toBe(true);
    expect(inferCell('')).toBe(null);
  });
  it('cellToString 处理日期和布尔值', () => {
    expect(cellToString(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(cellToString(new Date(2026, 0, 5, 9, 30))).toBe('2026-01-05 09:30:00');
    expect(cellToString(false)).toBe('FALSE');
    expect(cellToString(null)).toBe('');
  });
  it('decodeText 不是 UTF-8 时退回 GBK', () => {
    const gbk = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]); // “你好”
    expect(decodeText(gbk)).toEqual({ text: '你好', encoding: 'GBK' });
    expect(decodeText(new TextEncoder().encode('你好')).encoding).toBe('UTF-8');
  });
  it('decodeText 认得各地常用的旧编码和 UTF-16（样本用 Python 按各编码写出）', () => {
    const dir = 'tests/fixtures/encodings';
    const expected: Record<string, string> = JSON.parse(readFileSync(`${dir}/expected.json`, 'utf8'));
    const want: Record<string, string> = {
      zh: 'GBK', zhTW: 'Big5', ja: 'Shift_JIS', ko: 'EUC-KR', ru: 'Windows-1251', ruKoi: 'KOI8-R', fr: 'Windows-1252',
      de: 'Windows-1252', pl: 'Windows-1250', el: 'Windows-1253', tr: 'Windows-1254', he: 'Windows-1255',
      ar: 'Windows-1256', th: 'Windows-874', utf16le: 'UTF-16LE', utf16be: 'UTF-16BE',
    };
    for (const [k, enc] of Object.entries(want)) {
      const r = decodeText(new Uint8Array(readFileSync(`${dir}/${k}.csv`)));
      expect([k, r.encoding, r.text]).toEqual([k, enc, expected[k]]);
    }
  });
  it('decodeText 认 BOM', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toEqual({ text: 'a', encoding: 'UTF-8' });
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0]))).toEqual({ text: 'a', encoding: 'UTF-16LE' });
  });
});

describe('Excel', () => {
  it('CSV → xlsx → 读回，数值和文本类型正确，多个 CSV 变成多个工作表', async () => {
    const buf = await csvToXlsx(
      [
        { name: '销售.csv', text: '产品,数量,编号\n苹果,12,007\n香蕉,3.5,010' },
        { name: '销售.csv', text: 'a;b\n1;2', delimiter: ';' },
      ],
      { inferTypes: true },
    );
    const wb = await readWorkbook(buf);
    expect(wb.map((s) => s.name)).toEqual(['销售', '销售 (2)']);
    expect(wb[0].rows).toEqual([
      ['产品', '数量', '编号'],
      ['苹果', 12, '007'],
      ['香蕉', 3.5, '010'],
    ]);
    expect(wb[1].rows).toEqual([['a', 'b'], [1, 2]]);
    const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(sheetToCsv(wb[0].rows, { delimiter: ',', bom: true }));
    expect(csv).toBe('\ufeff产品,数量,编号\r\n苹果,12,007\r\n香蕉,3.5,010');
  });
  it('不识别数字时全部保留为文本', async () => {
    const wb = await readWorkbook(await csvToXlsx([{ name: 'x.csv', text: 'n\n12' }], { inferTypes: false }));
    expect(wb[0].rows).toEqual([['n'], ['12']]);
  });
  it('无效文件给出可读错误', async () => {
    await expect(readWorkbook(new TextEncoder().encode('nope').buffer)).rejects.toThrow(/err.xlsxUnreadable/);
  });
  it('safeSheetName 去掉非法字符并截断', () => {
    const used = new Set<string>();
    expect(safeSheetName('a/b:c?.csv', used)).toBe('a_b_c_');
    expect(safeSheetName('x'.repeat(40), used)).toHaveLength(31);
  });
});

describe('Word', () => {
  it('docx 转 HTML，保留标题、加粗和表格', async () => {
    const r = await docxToHtml(await makeDocx(), '测试');
    expect(r.body).toContain('<h1>测试标题</h1>');
    expect(r.body).toContain('<strong>加粗文字</strong>');
    expect(r.body).toContain('<table>');
    expect(r.html).toContain('<title>测试</title>');
    expect(r.text).toContain('普通段落，加粗文字');
  });
  it('不是 docx 时给出可读错误', async () => {
    await expect(docxToHtml(new TextEncoder().encode('nope').buffer)).rejects.toThrow(/err.docxUnreadable/);
  });
});
