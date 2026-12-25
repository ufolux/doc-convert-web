import type { MessageKey, Params } from '../i18n';
/**
 * Worker 里能执行的转换操作。key 是操作名，value 是实际函数。
 * 每个转换器都按需动态导入，没用到的功能不会被下载。
 */
export const ops = {
  merge: async (...a: Parameters<typeof import('../converters/pdf').mergePdfs>) =>
    (await import('../converters/pdf')).mergePdfs(...a),
  split: async (...a: Parameters<typeof import('../converters/pdf').splitPdf>) =>
    (await import('../converters/pdf')).splitPdf(...a),
  organize: async (...a: Parameters<typeof import('../converters/organize').organizePdf>) =>
    (await import('../converters/organize')).organizePdf(...a),
  imagesToPdf: async (...a: Parameters<typeof import('../converters/images').imagesToPdf>) =>
    (await import('../converters/images')).imagesToPdf(...a),
  docxToHtml: async (...a: Parameters<typeof import('../converters/word').docxToHtml>) =>
    (await import('../converters/word')).docxToHtml(...a),
  readWorkbook: async (...a: Parameters<typeof import('../converters/sheets').readWorkbook>) =>
    (await import('../converters/sheets')).readWorkbook(...a),
  sheetToCsv: async (...a: Parameters<typeof import('../converters/sheets').sheetToCsv>) =>
    (await import('../converters/sheets')).sheetToCsv(...a),
  csvToXlsx: async (...a: Parameters<typeof import('../converters/sheets').csvToXlsx>) =>
    (await import('../converters/sheets')).csvToXlsx(...a),
};

export type Ops = typeof ops;
export type OpName = keyof Ops;

export interface Request {
  id: number;
  op: OpName;
  args: unknown[];
}

export type Response =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; message: string; key?: MessageKey; params?: Params };
