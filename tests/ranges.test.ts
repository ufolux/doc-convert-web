import { describe, it, expect } from 'vitest';
import { parseRanges, chunkPages, describePages } from '../src/converters/ranges';

describe('parseRanges', () => {
  it('解析单页、区间和开放区间', () => {
    expect(parseRanges('1-3, 5, 8-', 10)).toEqual([[0, 1, 2], [4], [7, 8, 9]]);
    expect(parseRanges('-2', 5)).toEqual([[0, 1]]);
  });
  it('接受中文分隔符和波浪号', () => {
    expect(parseRanges('1~2，4、6；7', 8)).toEqual([[0, 1], [3], [5], [6]]);
  });
  it('倒序区间按倒序输出', () => {
    expect(parseRanges('3-1', 3)).toEqual([[2, 1, 0]]);
  });
  it('越界或无法识别时报错', () => {
    expect(() => parseRanges('0', 3)).toThrow(/err.pageOutOfRange/);
    expect(() => parseRanges('4', 3)).toThrow(/err.pageOutOfRange/);
    expect(() => parseRanges('a-b', 3)).toThrow(/err.rangeInvalid/);
    expect(() => parseRanges('-', 3)).toThrow(/err.rangeInvalid/);
    expect(() => parseRanges('  ', 3)).toThrow(/err.rangesEmpty/);
  });
});

describe('chunkPages', () => {
  it('按 n 页分组，最后一组可以不足', () => {
    expect(chunkPages(5, 2)).toEqual([[0, 1], [2, 3], [4]]);
    expect(chunkPages(3, 1)).toEqual([[0], [1], [2]]);
    expect(() => chunkPages(3, 0)).toThrow();
  });
});

describe('describePages', () => {
  it('把连续页码合并成区间', () => {
    expect(describePages([0, 1, 2, 4, 6, 7])).toBe('1-3,5,7-8');
    expect(describePages([3])).toBe('4');
  });
});
