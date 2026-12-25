/**
 * 界面多语言。每种语言是一个单独的 chunk，只下载当前语言那一份。
 *
 * 文案写法：`{name}` 是参数；`{n, plural, one {# file} other {# files}}` 按数量选择单复数
 * （规则来自浏览器的 Intl.PluralRules，`#` 会换成数字）。
 */
import type { Messages, MessageKey } from './locales/en';

export type { MessageKey };
export type Params = Record<string, string | number>;

export interface LocaleInfo {
  code: string;
  /** 用这种语言自己写的名字，显示在语言菜单里。 */
  name: string;
  rtl?: boolean;
}

/** 支持的语言，按菜单顺序排列。 */
export const LOCALES: LocaleInfo[] = [
  { code: 'en', name: 'English' },
  { code: 'zh-CN', name: '简体中文' },
  { code: 'zh-TW', name: '繁體中文' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'ru', name: 'Русский' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'ar', name: 'العربية', rtl: true },
  { code: 'hi', name: 'हिन्दी' },
];

const STORAGE_KEY = 'doc-lang';
const loaders = import.meta.glob<{ default: Messages }>('./locales/*.ts');

let messages: Partial<Messages> = {};
let current = 'en';
let plural = new Intl.PluralRules('en');

export function locale(): string {
  return current;
}

export function isRtl(): boolean {
  return !!LOCALES.find((l) => l.code === current)?.rtl;
}

/** 把浏览器给出的语言标签对应到我们支持的语言。 */
export function matchLocale(tags: readonly string[]): string | null {
  for (const raw of tags) {
    const tag = raw.toLowerCase();
    if (tag.startsWith('zh')) return /hant|tw|hk|mo/.test(tag) ? 'zh-TW' : 'zh-CN';
    if (tag.startsWith('pt')) return 'pt-BR';
    const base = tag.split('-')[0];
    const hit = LOCALES.find((l) => l.code.toLowerCase() === base);
    if (hit) return hit.code;
  }
  return null;
}

/** 选语言的顺序：地址栏 ?lang=、上次手动选的、浏览器语言、英文。 */
export function pickLocale(): string {
  const fromUrl = new URLSearchParams(location.search).get('lang');
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    /* 隐私模式下可能读不了 */
  }
  return matchLocale([fromUrl ?? '', saved ?? '', ...(navigator.languages ?? [navigator.language])].filter(Boolean)) ?? 'en';
}

export function saveLocale(code: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    /* 忽略 */
  }
}

export async function loadLocale(code: string): Promise<void> {
  const load = loaders[`./locales/${code}.ts`] ?? loaders['./locales/en.ts'];
  messages = (await load()).default;
  current = LOCALES.some((l) => l.code === code) ? code : 'en';
  plural = new Intl.PluralRules(current);
  document.documentElement.lang = current;
  document.documentElement.dir = isRtl() ? 'rtl' : 'ltr';
}

function format(template: string, params?: Params, isolate = false): string {
  if (!params) return template;
  // 从右往左的语言里，文件名、大小这类从左往右的片段用 Unicode 隔离符包起来，免得和周围的文字搅在一起
  const show = (v: string) => (isolate ? `\u2068${v}\u2069` : v);
  return template
    .replace(/\{(\w+), plural,((?:\s*(?:=\d+|\w+)\s*\{[^{}]*\})+)\s*\}/g, (_, name: string, body: string) => {
      const n = Number(params[name]);
      const forms = new Map<string, string>();
      for (const m of body.matchAll(/(=\d+|\w+)\s*\{([^{}]*)\}/g)) forms.set(m[1], m[2]);
      const text = forms.get(`=${n}`) ?? forms.get(plural.select(n)) ?? forms.get('other') ?? '';
      return text.replace(/#/g, num(n));
    })
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? (typeof params[k] === 'number' ? num(params[k] as number) : show(String(params[k]))) : m));
}

/** 按当前语言格式化数字（阿拉伯语、印地语等用自己的写法时也能正确显示）。 */
export function num(n: number, digits?: number): string {
  return n.toLocaleString(current, digits === undefined ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function t(key: MessageKey, params?: Params): string {
  // 文件名里不能有隔离符
  return format(messages[key] ?? key, params, isRtl() && !/fileName|zipName/i.test(key));
}

/** 填好页面里写死的文字：data-i18n="键"，data-i18n-attr="属性:键;属性:键"。 */
export function applyStatic(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n as MessageKey);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((el) => {
    for (const pair of el.dataset.i18nAttr!.split(';')) {
      const [attr, key] = pair.split(':');
      if (attr && key) el.setAttribute(attr.trim(), t(key.trim() as MessageKey));
    }
  });
}
