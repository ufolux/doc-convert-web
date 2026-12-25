import { UserError } from './errors';
import { parseCsv, toCsv, inferCell, type Delimiter } from './csv';

export interface SheetRows {
  name: string;
  rows: unknown[][];
}

/** 读取 .xlsx 的所有工作表。 */
export async function readWorkbook(bytes: ArrayBuffer): Promise<SheetRows[]> {
  const { default: readXlsxFile } = await import('read-excel-file/universal');
  try {
    const sheets = await readXlsxFile(bytes);
    return sheets.map((s) => ({ name: s.sheet, rows: s.data }));
  } catch {
    throw new UserError('无法读取这个表格。目前只支持 .xlsx，旧版 .xls 请先另存为 .xlsx');
  }
}

export interface CsvOptions {
  delimiter: Delimiter;
  /** 加上 UTF-8 BOM，Excel 打开中文才不会乱码。 */
  bom: boolean;
}

export function sheetToCsv(rows: unknown[][], opts: CsvOptions): Uint8Array {
  const text = (opts.bom ? '\ufeff' : '') + toCsv(rows, opts.delimiter);
  return new TextEncoder().encode(text);
}

export interface XlsxInput {
  name: string;
  text: string;
  /** 不填时自动识别。 */
  delimiter?: Delimiter;
}

/** Excel 工作表名不能超过 31 个字符，也不能含 \ / ? * [ ] :，且不能重名。 */
export function safeSheetName(name: string, used: Set<string>): string {
  let base = name.replace(/\.(csv|tsv|txt)$/i, '').replace(/[\\/?*[\]:]/g, '_').trim().slice(0, 31) || 'Sheet';
  let n = base;
  for (let i = 2; used.has(n.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    n = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(n.toLowerCase());
  return n;
}

/** 把一个或多个 CSV 写成一个 .xlsx，每个 CSV 一个工作表。 */
export async function csvToXlsx(inputs: XlsxInput[], opts: { inferTypes: boolean }): Promise<ArrayBuffer> {
  if (inputs.length === 0) throw new UserError('请至少添加一个 CSV 文件');
  const { default: writeXlsxFile } = await import('write-excel-file/universal');
  const used = new Set<string>();
  const sheets = inputs.map((inp) => {
    const rows = parseCsv(inp.text, inp.delimiter);
    const data = rows.map((r) => r.map((c) => (opts.inferTypes ? inferCell(c) : c === '' ? null : c)));
    return { sheet: safeSheetName(inp.name, used), data: data.length ? data : [[null]] };
  });
  return writeXlsxFile(sheets as never).toArrayBuffer();
}
