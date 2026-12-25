import { UserError } from './errors';
/**
 * 解析页码范围字符串，返回分组后的页码（从 0 开始）。
 *
 * 语法（页码从 1 开始，与用户看到的一致）：
 *   "1-3, 5, 8-"   → [[0,1,2],[4],[7..last]]
 *   "-3"           → [[0,1,2]]
 *   "1-3 5"        → 空格和中文逗号、顿号、分号也算分隔符
 * 倒序范围 "5-3" 会按 5,4,3 输出。
 */
export class RangeError extends UserError {}

export function parseRanges(input: string, pageCount: number): number[][] {
  if (pageCount < 1) throw new RangeError('err.noPages');
  const tokens = input
    .split(/[,，、;；\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new RangeError('err.rangesEmpty');

  const groups: number[][] = [];
  for (const raw of tokens) {
    const t = raw.replace(/[–—~～至到]/g, '-');
    const m = /^(\d*)-(\d*)$/.exec(t);
    let start: number;
    let end: number;
    if (m) {
      if (m[1] === '' && m[2] === '') throw new RangeError('err.rangeInvalid', { range: raw });
      start = m[1] === '' ? 1 : Number(m[1]);
      end = m[2] === '' ? pageCount : Number(m[2]);
    } else if (/^\d+$/.test(t)) {
      start = end = Number(t);
    } else {
      throw new RangeError('err.rangeInvalid', { range: raw });
    }
    for (const n of [start, end]) {
      if (n < 1 || n > pageCount) {
        throw new RangeError('err.pageOutOfRange', { page: n, count: pageCount });
      }
    }
    const step = start <= end ? 1 : -1;
    const group: number[] = [];
    for (let p = start; p !== end + step; p += step) group.push(p - 1);
    groups.push(group);
  }
  return groups;
}

/** 每 n 页一组。 */
export function chunkPages(pageCount: number, n: number): number[][] {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('err.chunkInvalid');
  const groups: number[][] = [];
  for (let i = 0; i < pageCount; i += n) {
    groups.push(Array.from({ length: Math.min(n, pageCount - i) }, (_, k) => i + k));
  }
  return groups;
}

/** 把一组页码（从 0 开始）写成用户能读的形式，例如 [0,1,2,4] → "1-3,5"。 */
export function describePages(pages: number[]): string {
  const parts: string[] = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? `${pages[i] + 1}` : `${pages[i] + 1}-${pages[j] + 1}`);
    i = j + 1;
  }
  return parts.join(',');
}
