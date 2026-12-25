import { COMMON_HAN, COMMON_HANGUL, TRAD } from '../lib/scripts';

/** RFC 4180 风格的 CSV 解析与生成，支持引号、引号内换行和 "" 转义。 */

export type Delimiter = ',' | ';' | '\t' | '|';
const CANDIDATES: Delimiter[] = [',', ';', '\t', '|'];

/** 根据前几行猜分隔符：选在各行出现次数最多且最稳定的那个。 */
export function detectDelimiter(text: string): Delimiter {
  const lines = text.split(/\r\n|\n|\r/).filter((l) => l.trim()).slice(0, 20);
  if (lines.length === 0) return ',';
  let best: Delimiter = ',';
  let bestScore = -1;
  for (const d of CANDIDATES) {
    const counts = lines.map((l) => countOutsideQuotes(l, d));
    const min = Math.min(...counts);
    if (min === 0) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const score = min * (consistent ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function countOutsideQuotes(line: string, d: string): number {
  let n = 0;
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === d && !q) n++;
  }
  return n;
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsv(input: string, delimiter?: Delimiter): string[][] {
  const text = stripBom(input);
  const d = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === d) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else {
      field += ch;
    }
    i++;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function toCsv(rows: unknown[][], delimiter: Delimiter = ','): string {
  return rows
    .map((r) =>
      r
        .map((v) => {
          const s = cellToString(v);
          return /["\r\n]/.test(s) || s.includes(delimiter) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(delimiter),
    )
    .join('\r\n');
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 把单元格值转成文本。日期按本地时间写成 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss。 */
export function cellToString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const date = `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
    const hasTime = v.getHours() || v.getMinutes() || v.getSeconds();
    return hasTime ? `${date} ${pad(v.getHours())}:${pad(v.getMinutes())}:${pad(v.getSeconds())}` : date;
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

/**
 * 把 CSV 文本单元格转成 Excel 值：看起来像普通数字的转成数字，
 * 但保留前导零（如 007、手机号）、超过 15 位有效数字的长串（如身份证号）为文本。
 */
export function inferCell(s: string): string | number | boolean | null {
  if (s === '') return null;
  const t = s.trim();
  if (/^(TRUE|FALSE)$/i.test(t)) return t.toUpperCase() === 'TRUE';
  if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(t)) return s;
  if (t.replace(/[-.eE+]/g, '').replace(/^0+/, '').length > 15) return s;
  const n = Number(t);
  return Number.isFinite(n) ? n : s;
}

/**
 * 按字节猜 CSV 的编码并解码。
 * 先看 BOM 和 UTF-16 的零字节特征，再试 UTF-8（严格模式，出错就说明不是），
 * 都不是时把各地常用的旧编码都试一遍，挑解出来最像正常文字的那个：
 * 中日韩编码看常用字所占比例，单字节编码看每个词是不是同一种文字、大小写是否正常。
 * hint 是界面语言，分数接近时优先用这种语言常用的编码。
 */
export function decodeText(bytes: Uint8Array, hint = ''): { text: string; encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16LE' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16BE' };
  const utf16 = guessUtf16(bytes);
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), encoding: utf16.toUpperCase() };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    /* 不是 UTF-8 */
  }
  const sample = bytes.subarray(0, 256 * 1024);
  let best: { label: string; name: string; score: number } | null = null;
  for (const c of LEGACY) {
    let text: string;
    try {
      text = new TextDecoder(c.label, { fatal: true }).decode(sample.length < bytes.length ? trimTail(sample) : sample);
    } catch {
      continue;
    }
    const score = (c.cjk ? cjkScore(text) : alphabetScore(text)) + (c.langs.some((l) => hint.startsWith(l)) ? 0.03 : 0);
    if (!best || score > best.score) best = { label: c.label, name: c.name, score };
  }
  if (!best) return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' };
  return { text: new TextDecoder(best.label).decode(bytes), encoding: best.name };
}

/** 各地常用的旧编码。顺序也是分数相同时的优先顺序。 */
const LEGACY: { label: string; name: string; cjk: boolean; langs: string[] }[] = [
  { label: 'gb18030', name: 'GBK', cjk: true, langs: ['zh-CN', 'zh'] },
  { label: 'big5', name: 'Big5', cjk: true, langs: ['zh-TW'] },
  { label: 'shift_jis', name: 'Shift_JIS', cjk: true, langs: ['ja'] },
  { label: 'euc-kr', name: 'EUC-KR', cjk: true, langs: ['ko'] },
  { label: 'windows-1252', name: 'Windows-1252', cjk: false, langs: ['en', 'es', 'fr', 'de', 'pt'] },
  { label: 'windows-1251', name: 'Windows-1251', cjk: false, langs: ['ru'] },
  { label: 'windows-1250', name: 'Windows-1250', cjk: false, langs: [] },
  { label: 'windows-1253', name: 'Windows-1253', cjk: false, langs: [] },
  { label: 'windows-1254', name: 'Windows-1254', cjk: false, langs: [] },
  { label: 'windows-1255', name: 'Windows-1255', cjk: false, langs: [] },
  { label: 'windows-1256', name: 'Windows-1256', cjk: false, langs: ['ar'] },
  { label: 'windows-874', name: 'Windows-874', cjk: false, langs: [] },
  { label: 'koi8-r', name: 'KOI8-R', cjk: false, langs: [] },
];

/** 截取样本时可能把一个多字节字符切成两半，去掉末尾不完整的那一行。 */
function trimTail(u8: Uint8Array): Uint8Array {
  const nl = u8.lastIndexOf(0x0a);
  return nl > 0 ? u8.subarray(0, nl + 1) : u8;
}

/** 没有 BOM 的 UTF-16：ASCII 字符的高字节是 0，零字节集中在奇数位或偶数位。 */
function guessUtf16(u8: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const n = Math.min(u8.length, 4096) & ~1;
  if (n < 4) return null;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < n; i += 2) {
    if (u8[i] === 0) even++;
    if (u8[i + 1] === 0) odd++;
  }
  const half = n / 2;
  if (odd > half * 0.3 && even < half * 0.05) return 'utf-16le';
  if (even > half * 0.3 && odd < half * 0.05) return 'utf-16be';
  return null;
}

const CJK_PUNCT = /[\u3000-\u303f\uff00-\uffef]/;

/** 中日韩编码：非 ASCII 字符里常用字（含假名、全角标点）占多少。 */
function cjkScore(text: string): number {
  let total = 0;
  let good = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) continue;
    total++;
    if (COMMON_HAN.has(ch) || TRAD.has(ch) || COMMON_HANGUL.has(ch) || (cp >= 0x3040 && cp <= 0x30ff) || CJK_PUNCT.test(ch)) good++;
  }
  // 中文常用字表只覆盖大约七成的字，乘上系数和单字节编码的分数放在同一个尺度上
  return total ? Math.min(1, (good / total) * 1.4) : 0;
}

/**
 * 单字节编码：把文字切成词，看每个含非 ASCII 字母的词像不像真的词。
 * 同一个词里混了两种文字、大小写乱跳、拉丁字母的词里几乎全是带音标的字母，都说明解错了。
 */
function alphabetScore(text: string): number {
  let total = 0;
  let good = 0;
  const letters = new Map<string, number>();
  let upper = 0;
  let thaiVowels = 0;
  for (const m of text.matchAll(/[\p{L}\p{M}]+|[^\p{L}\p{M}\s\x00-\x7f]/gu)) {
    const w = m[0];
    const nonAscii = [...w].filter((c) => c.charCodeAt(0) >= 0x80).length;
    if (!nonAscii) continue;
    total += nonAscii;
    if (!/\p{L}/u.test(w[0])) {
      // 单独的符号：常见的引号、货币、度数等算正常，其余（多半是解错出来的怪符号）不算
      if (/[«»“”‘’„–—…€£¥°±×÷§©®·¡¿²³µ¼½¾№]/.test(w)) good += nonAscii;
      continue;
    }
    const scripts = new Set([...w].filter((c) => /\p{L}/u.test(c)).map(scriptName));
    if (scripts.size !== 1) continue;
    const [script] = scripts;
    if (/[\p{Ll}][\p{Lu}]/u.test(w)) continue;
    // 冰岛语以外几乎不用的字母，多半是土耳其语、波兰语、俄文等按西欧编码解错了
    if (script === 'Latin' && /[ÞþÐðÝý¯ªº]/.test(w)) continue;
    for (const c of w) {
      if (c.charCodeAt(0) < 0x80) continue;
      letters.set(script, (letters.get(script) ?? 0) + 1);
      if (/\p{Lu}/u.test(c)) upper++;
      if (/[\u0e30-\u0e3a\u0e40-\u0e4e]/.test(c)) thaiVowels++;
    }
    good += nonAscii;
  }
  if (!total) return 0;
  let score = good / total;
  // 用拉丁字母的语言里带音标的字母只占一小部分（法语约 4%，波兰语约 8%）；
  // 一大半都带音标，多半是希腊文、俄文等按西欧编码解错了
  const asciiLetters = text.match(/[A-Za-z]/g)?.length ?? 0;
  const latin = letters.get('Latin') ?? 0;
  if (latin >= 10 && latin / (latin + asciiLetters) > 0.4) score -= 0.5;
  const [main, count] = [...letters].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  // 俄文、希腊文的真文字总有大写字母（句首、人名）；一个大写都没有，多半是别的文字解错了
  if ((main === 'Cyrillic' || main === 'Greek') && count >= 15 && upper === 0) score -= 0.2;
  // 泰文的元音和声调符号很多；几乎没有时多半是韩文等编码解错了
  if (main === 'Thai' && count >= 10 && thaiVowels / count < 0.2) score -= 0.4;
  return score;
}

const SCRIPT_TESTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Thai'].map((s) => [s, new RegExp(`\\p{sc=${s}}`, 'u')] as const);

function scriptName(ch: string): string {
  return SCRIPT_TESTS.find(([, re]) => re.test(ch))?.[0] ?? 'Other';
}
