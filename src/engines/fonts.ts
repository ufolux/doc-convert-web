/**
 * 按文档里的文字挑字体。引擎自带拉丁、希腊、西里尔、阿拉伯、希伯来等文字的字体；
 * 中日韩、泰文、印度各种文字等字体太大，只在文档用到时才下载，而且只下用到的那几种。
 *
 * 构建时（scripts/build-engine.mjs）把每个字体覆盖哪些字符写进 coverage.json（基本多文种平面的位图），
 * 这里读出文档里的字符，找出引擎自带字体缺的那些，再挑能补上的字体。
 */
import { engineBase, type Manifest } from './EngineManager';
import { COMMON_HAN, COMMON_HANGUL, looksTraditional } from '../lib/scripts';

export interface FontInfo {
  file: string;
  /** 字体对应的语言或文字，例如 th、zh-Hans、ja。 */
  lang: string;
  bits: Uint8Array;
}

export interface Coverage {
  bundled: Uint8Array;
  fonts: FontInfo[];
}

const decode64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const has = (bits: Uint8Array, cp: number) => cp < 0x10000 && (bits[cp >> 3] & (1 << (cp & 7))) !== 0;

let coverage: Promise<Coverage> | null = null;

export function loadCoverage(m: Manifest): Promise<Coverage> {
  coverage ??= fetch(engineBase(m.version) + 'coverage.json')
    .then((r) => {
      if (!r.ok) throw new Error(`coverage.json: HTTP ${r.status}`);
      return r.json() as Promise<{ bundled: string; fonts: { file: string; lang: string; bits: string }[] }>;
    })
    .then((j) => ({ bundled: decode64(j.bundled), fonts: j.fonts.map((f) => ({ ...f, bits: decode64(f.bits) })) }))
    .catch((e) => {
      coverage = null;
      throw e;
    });
  return coverage;
}

export interface DocText {
  /** 文档里出现过的字符（去重前的一段样本就够了）。 */
  text: string;
  /** 文档里标注的语言，例如 ja-JP、zh-TW、ko-KR。 */
  langs: string[];
}

const KANA = /[\u3040-\u30ff]/g;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * 挑出需要下载的字体文件。
 * 中日韩共用汉字，同一个字在简体、繁体、日文、韩文里写法不同，所以汉字按文档的语言选一种字体：
 * 有韩文字母选韩文，假名多选日文，标了繁体选繁体，其余用简体。
 */
export function pickFonts(doc: DocText, cov: Coverage): string[] {
  const missing = new Set<number>();
  for (const ch of doc.text) {
    const cp = ch.codePointAt(0)!;
    if (cp > 0x7f && cp < 0x10000 && !has(cov.bundled, cp)) missing.add(cp);
  }
  if (!missing.size) return [];

  const langs = doc.langs.map((l) => l.toLowerCase());
  const kana = doc.text.match(KANA)?.length ?? 0;
  let cjk: string;
  if (HANGUL.test(doc.text) || langs.some((l) => l.startsWith('ko'))) cjk = 'ko';
  else if (kana >= 2 || langs.some((l) => l.startsWith('ja'))) cjk = 'ja';
  else if (langs.some((l) => /^zh-(tw|hk|mo|hant)/.test(l)) || looksTraditional(doc.text)) cjk = 'zh-Hant';
  else cjk = 'zh-Hans';
  const cjkOrder = [cjk, ...['zh-Hans', 'zh-Hant', 'ja', 'ko'].filter((l) => l !== cjk)];
  const isCjk = (f: FontInfo) => cjkOrder.includes(f.lang);
  // 小字体在前；中日韩字体按上面选的顺序放在最后，常见的标点、全角符号先用已选的那一种
  const order = [
    ...cov.fonts.filter((f) => !isCjk(f)),
    ...cjkOrder.map((l) => cov.fonts.find((f) => f.lang === l)).filter((f): f is FontInfo => !!f),
  ];
  const hasHan = [...missing].some((cp) => HAN.test(String.fromCharCode(cp)));
  const picked: string[] = [];
  if (hasHan) {
    // 汉字一定用选定的那种，避免被另一种中日韩字体抢先
    const first = order.find((f) => f.lang === cjk);
    if (first) take(first);
  }
  for (const f of order) {
    if (!missing.size) break;
    if (!picked.includes(f.file)) take(f);
  }
  return picked;

  function take(f: FontInfo): void {
    let used = false;
    for (const cp of missing) {
      if (has(f.bits, cp)) {
        missing.delete(cp);
        used = true;
      }
    }
    if (used) picked.push(f.file);
  }
}

const LANG_ATTR = /\b(?:w:val|w:eastAsia|w:bidi|lang|altLang|xml:lang|fo:language|style:language-asian|style:language-complex)="([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)"/g;
const COUNTRY_ATTR = /\b(?:fo:country|style:country-asian)="([A-Z]{2})"/g;
/** 不含正文的 XML：样式、主题、字体表等。中文版 Office 会在这些文件里写“宋体”之类的名字。 */
const NOT_TEXT = /^(\[Content_Types\]|_rels\/|docProps\/|.*\/_rels\/)|(fontTable|styles|theme\d*|settings|fonts|webSettings|presProps|viewProps|tableStyles|meta|manifest)\.xml$/i;
/** 读语言标注时也看样式文件，文档默认语言通常写在 styles.xml 里。 */
const LANG_SOURCES = /(styles|settings|document|content|presentation|slide\d*|sheet\d*|sharedStrings)\.xml$/i;
const MAX_TEXT = 2_000_000;

/** 读出文档里的文字和语言标注。.docx .pptx .xlsx .odt 等是 zip；.rtf 有 \u 转义；旧版二进制格式读 OLE 容器里的正文流。 */
export async function readDocText(bytes: ArrayBuffer): Promise<DocText> {
  const u8 = new Uint8Array(bytes);
  if (u8[0] === 0x50 && u8[1] === 0x4b) return readZip(bytes);
  if (new TextDecoder('latin1').decode(u8.subarray(0, 5)) === '{\\rtf') return readRtf(u8);
  if (u8[0] === 0xd0 && u8[1] === 0xcf && u8[2] === 0x11 && u8[3] === 0xe0) return { text: readOle(u8), langs: [] };
  return { text: utf16Runs(u8), langs: [] };
}

async function readZip(bytes: ArrayBuffer): Promise<DocText> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  const langs = new Set<string>();
  let text = '';
  for (const name of Object.keys(zip.files)) {
    if (!/\.xml$/i.test(name) || zip.files[name].dir) continue;
    const isText = !NOT_TEXT.test(name);
    if (!isText && !LANG_SOURCES.test(name)) continue;
    const xml = await zip.file(name)!.async('string');
    for (const m of xml.matchAll(LANG_ATTR)) langs.add(m[1]);
    for (const m of xml.matchAll(COUNTRY_ATTR)) langs.add(`zh-${m[1]}`);
    if (isText && text.length < MAX_TEXT) text += decodeEntities(xml.replace(/<[^>]*>/g, ''));
  }
  // fo:country 只对中文有意义，别的语言的国家代码去掉
  return { text, langs: [...langs].filter((l) => !/^zh-(?!tw|hk|mo|cn|sg|hans|hant)/i.test(l)) };
}

function decodeEntities(s: string): string {
  return s.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => {
    const cp = n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : Number(n);
    return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : '';
  });
}

function readRtf(u8: Uint8Array): DocText {
  const src = new TextDecoder('latin1').decode(u8);
  let text = '';
  for (const m of src.matchAll(/\\u(-?\d{1,5})/g)) {
    let n = Number(m[1]);
    if (n < 0) n += 65536;
    text += String.fromCharCode(n);
  }
  const langs: string[] = [];
  // \lang 1041 = 日文，1042 = 韩文，1028 = 繁体中文，2052 = 简体中文
  const ids: Record<string, string> = { '1041': 'ja', '1042': 'ko', '1028': 'zh-TW', '3076': 'zh-HK', '2052': 'zh-CN' };
  for (const m of src.matchAll(/\\(?:lang|langfe|deflangfe)(\d+)/g)) if (ids[m[1]]) langs.push(ids[m[1]]);
  return { text, langs };
}

const SCRIPT_HAN = 0;
const SCRIPT_HANGUL = 3;

const SCRIPTS = /\p{sc=Han}|\p{sc=Hiragana}|\p{sc=Katakana}|\p{sc=Hangul}|\p{sc=Thai}|\p{sc=Lao}|\p{sc=Devanagari}|\p{sc=Bengali}|\p{sc=Tamil}|\p{sc=Telugu}|\p{sc=Gujarati}|\p{sc=Gurmukhi}|\p{sc=Kannada}|\p{sc=Malayalam}|\p{sc=Sinhala}|\p{sc=Khmer}|\p{sc=Myanmar}|\p{sc=Ethiopic}|\p{sc=Arabic}|\p{sc=Hebrew}|\p{sc=Cyrillic}|\p{sc=Greek}|\p{sc=Armenian}|\p{sc=Georgian}/u;
const SCRIPT_LIST = SCRIPTS.source.split('|').map((s) => new RegExp(s, 'u'));

function scriptOf(ch: string): number {
  if (!SCRIPTS.test(ch)) return -1;
  const i = SCRIPT_LIST.findIndex((re) => re.test(ch));
  // 平假名、片假名和汉字常连在一起写，算同一种
  return i === 1 || i === 2 ? 0 : i;
}

/**
 * 一段连续的同种文字算不算真正的文字。图片之类的压缩数据看起来像随机字符，
 * 汉字和韩文音节的编码范围很大，随机数据常会碰上，所以要求里面多数是常用字（假名也算常用）；
 * 其他文字的编码范围只有一百多个位置，随机碰上连续 4 个几乎不可能。
 */
function isText(len: number, script: number, common: number): boolean {
  if (script !== SCRIPT_HAN && script !== SCRIPT_HANGUL) return len >= 4;
  return (len >= 6 && common * 2 >= len) || (len >= 3 && common === len);
}

/** 在二进制数据里找 UTF-16LE 的文字。 */
export function utf16Runs(u8: Uint8Array, maxBytes = 64 * 1024 * 1024): string {
  const n = Math.min(u8.length, maxBytes) & ~1;
  let out = '';
  for (const start of [0, 1]) {
    let run = '';
    let script = -1;
    let common = 0;
    let letters = 0;
    const flush = () => {
      if (isText(letters, script, common)) out += run + ' ';
      run = '';
      script = -1;
      common = 0;
      letters = 0;
    };
    for (let i = start; i + 1 < n; i += 2) {
      const cp = u8[i] | (u8[i + 1] << 8);
      if (cp < 0x370 || (cp >= 0xd800 && cp < 0xe000)) {
        // 空格和常见标点不打断一段文字
        if (cp !== 0x20 || !run) flush();
        else run += ' ';
        continue;
      }
      const ch = String.fromCharCode(cp);
      if (/[\u3000-\u303f\uff00-\uffef]/.test(ch) && run) {
        run += ch;
        continue;
      }
      const s = scriptOf(ch);
      if (s < 0 || (script >= 0 && s !== script)) {
        flush();
        if (s < 0) continue;
      }
      script = s;
      run += ch;
      letters++;
      if ((s === SCRIPT_HAN && (COMMON_HAN.has(ch) || (cp >= 0x3040 && cp <= 0x30ff))) || (s === SCRIPT_HANGUL && COMMON_HANGUL.has(ch))) common++;
      if (out.length > MAX_TEXT) return out;
    }
    flush();
  }
  return out;
}

/** 读旧版 Office（.doc .xls .ppt）的 OLE 复合文件，只取放正文的流，跳过放图片的流。 */
function readOle(u8: Uint8Array): string {
  try {
    const streams = oleStreams(u8, /^(WordDocument|1Table|0Table|PowerPoint Document|Workbook|Book)$/);
    if (streams.length) return streams.map((s) => utf16Runs(s)).join(' ');
  } catch {
    /* 文件结构不标准时退回到整个文件扫描 */
  }
  return utf16Runs(u8);
}

function oleStreams(u8: Uint8Array, want: RegExp): Uint8Array[] {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const secSize = 1 << dv.getUint16(30, true);
  const miniSize = 1 << dv.getUint16(32, true);
  const dirStart = dv.getUint32(48, true);
  const miniCutoff = dv.getUint32(56, true);
  const miniFatStart = dv.getUint32(60, true);
  const difatStart = dv.getUint32(68, true);
  const sector = (i: number) => u8.subarray(512 + i * secSize, 512 + (i + 1) * secSize);
  const END = 0xfffffffe;

  // 文件分配表的位置：头部 109 个，其余在 DIFAT 链里
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = dv.getUint32(76 + i * 4, true);
    if (s >= 0xfffffffa) break;
    fatSectors.push(s);
  }
  for (let d = difatStart, guard = 0; d < 0xfffffffa && guard < 10000; guard++) {
    const sec = new DataView(sector(d).slice().buffer);
    for (let i = 0; i < secSize / 4 - 1; i++) {
      const s = sec.getUint32(i * 4, true);
      if (s < 0xfffffffa) fatSectors.push(s);
    }
    d = sec.getUint32(secSize - 4, true);
  }
  const fat = new Uint32Array(fatSectors.length * (secSize / 4));
  fatSectors.forEach((s, k) => fat.set(new Uint32Array(sector(s).slice().buffer), k * (secSize / 4)));

  const chain = (start: number, next: Uint32Array, get: (i: number) => Uint8Array, size: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    for (let s = start, guard = 0; s !== END && s < next.length && guard < next.length; guard++, s = next[s]) parts.push(get(s));
    const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.length;
    }
    return all.subarray(0, size);
  };

  const dir = chain(dirStart, fat, sector, Infinity);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const len = dir[o + 64] | (dir[o + 65] << 8);
    const name = new TextDecoder('utf-16le').decode(dir.subarray(o, o + Math.max(0, len - 2)));
    const e = new DataView(dir.buffer, dir.byteOffset + o, 128);
    entries.push({ name, type: dir[o + 66], start: e.getUint32(116, true), size: e.getUint32(120, true) });
  }
  const root = entries.find((e) => e.type === 5);
  let mini: { data: Uint8Array; fat: Uint32Array } | null = null;
  const getMini = () => {
    if (!mini && root) {
      const data = chain(root.start, fat, sector, root.size);
      const mf = chain(miniFatStart, fat, sector, Infinity);
      mini = { data, fat: new Uint32Array(mf.slice().buffer, 0, mf.length >> 2) };
    }
    return mini;
  };

  const out: Uint8Array[] = [];
  for (const e of entries) {
    if (e.type !== 2 || !want.test(e.name)) continue;
    if (e.size < miniCutoff) {
      const m = getMini();
      if (m) out.push(chain(e.start, m.fat, (i) => m.data.subarray(i * miniSize, (i + 1) * miniSize), e.size));
    } else {
      out.push(chain(e.start, fat, sector, e.size));
    }
  }
  return out;
}
