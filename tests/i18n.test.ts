// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import en from '../src/i18n/locales/en';
import { LOCALES, matchLocale, loadLocale, t, applyStatic } from '../src/i18n';
import type { Messages } from '../src/i18n/locales/en';

const files = import.meta.glob<{ default: Messages }>('../src/i18n/locales/*.ts', { eager: true });
const all = Object.fromEntries(Object.entries(files).map(([p, m]) => [p.match(/([\w-]+)\.ts$/)![1], m.default]));

/** 文案里用到的参数名（复数分支里的 # 不算）。 */
// 文件名里“共几个”和“另外几个”是同一件事，各语言按习惯二选一
const params = (s: string) => new Set([...s.matchAll(/\{(\w+)(?:, plural,|\})/g)].map((m) => (m[1] === 'total' ? 'more' : m[1])));

describe('语言文件', () => {
  it('菜单里的每种语言都有文件', () => {
    for (const l of LOCALES) expect(all[l.code], l.code).toBeDefined();
  });
  it('每种语言的键和参数都和英文一致', () => {
    for (const [code, msgs] of Object.entries(all)) {
      expect(Object.keys(msgs).sort(), code).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en) as (keyof typeof en)[]) {
        expect([code, k, [...params(msgs[k])].sort()]).toEqual([code, k, [...params(en[k])].sort()]);
      }
    }
  });
  it('复数写法都能解析，结果里不剩花括号', async () => {
    for (const l of LOCALES) {
      await loadLocale(l.code);
      for (const n of [0, 1, 2, 3, 5, 11, 21, 100]) {
        for (const k of Object.keys(en) as (keyof typeof en)[]) {
          if (!en[k].includes('plural')) continue;
          const out = t(k, { n, files: n, pages: n, rows: n, cols: n, sheets: n, count: n, page: n, name: 'x', list: 'y', size: 's', encoding: 'e', delimiter: 'd' });
          expect([l.code, k, n, /[{}]/.test(out)]).toEqual([l.code, k, n, false]);
        }
      }
    }
  });
});

describe('选语言', () => {
  it('浏览器语言对应到支持的语言', () => {
    expect(matchLocale(['zh-HK'])).toBe('zh-TW');
    expect(matchLocale(['zh-Hant-TW'])).toBe('zh-TW');
    expect(matchLocale(['zh-Hans-CN', 'en'])).toBe('zh-CN');
    expect(matchLocale(['pt-PT'])).toBe('pt-BR');
    expect(matchLocale(['es-MX'])).toBe('es');
    expect(matchLocale(['nl-NL', 'de-AT'])).toBe('de');
    expect(matchLocale(['nl'])).toBeNull();
  });
  it('阿拉伯语从右往左，复数和数字按语言格式化', async () => {
    await loadLocale('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
    await loadLocale('ru');
    expect(document.documentElement.dir).toBe('ltr');
    expect(t('common.pages', { n: 1 })).toBe('1 страница');
    expect(t('common.pages', { n: 3 })).toBe('3 страницы');
    expect(t('common.pages', { n: 5 })).toBe('5 страниц');
    await loadLocale('en');
    expect(t('merge.summary', { files: 2, pages: t('common.pages', { n: 1 }) })).toBe('2 files, 1 page');
  });
  it('静态页面文字按 data-i18n 填好', async () => {
    document.body.innerHTML = '<h1 data-i18n="merge.title">x</h1><input data-i18n-attr="placeholder:split.rangesPlaceholder; aria-label:app.language">';
    await loadLocale('de');
    applyStatic();
    expect(document.querySelector('h1')!.textContent).toBe(all.de['merge.title']);
    expect(document.querySelector('input')!.getAttribute('aria-label')).toBe(all.de['app.language']);
  });
});
