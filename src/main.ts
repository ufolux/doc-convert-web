import './style.css';
import { initTabs } from './tabs';
import { toast } from './ui';
import { LOCALES, applyStatic, loadLocale, locale, pickLocale, saveLocale, t } from './i18n';

// 拖到页面其他位置时不要让浏览器直接打开文件
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/**
 * 每个工具是一个单独的模块，第一次打开它的标签页时才下载（Vite 会把它们拆成独立的 chunk）。
 * 这样首屏只加载页面框架，PDF、Word、Excel 的处理库都按需加载。
 */
const tools: Record<string, () => Promise<{ init: () => void }>> = {
  merge: () => import('./tools/merge'),
  split: () => import('./tools/split'),
  organize: () => import('./tools/organize'),
  pdf2img: () => import('./tools/pdf2img'),
  img2pdf: () => import('./tools/img2pdf'),
  word: () => import('./tools/word'),
  sheets: () => import('./tools/sheets'),
  office: () => import('./tools/office'),
};

const started = new Map<string, Promise<void>>();

function start(tool: string): Promise<void> {
  let p = started.get(tool);
  if (!p) {
    p = tools[tool]()
      .then((m) => m.init())
      .catch((e) => {
        started.delete(tool);
        console.error(e);
        toast(t('app.toolLoadFailed'), true);
      });
    started.set(tool, p);
  }
  return p;
}

/** 头部的语言菜单。换语言后整页刷新，所有工具都用新语言重新生成。 */
function initLanguageMenu(): void {
  const sel = document.getElementById('lang-select') as HTMLSelectElement | null;
  if (!sel) return;
  sel.replaceChildren(
    ...LOCALES.map((l) => {
      const o = document.createElement('option');
      o.value = l.code;
      o.lang = l.code;
      o.textContent = l.name;
      return o;
    }),
  );
  sel.value = locale();
  sel.addEventListener('change', () => {
    saveLocale(sel.value);
    const url = new URL(location.href);
    url.searchParams.delete('lang');
    location.replace(url.href);
  });
}

const i18nReady = loadLocale(pickLocale())
  .catch((e) => {
    console.error(e);
    return loadLocale('en');
  })
  .then(() => {
    applyStatic();
    document.title = t('app.title');
    // 处理中时上传区标题后面显示的文字（写在 CSS 的 ::after 里）
    document.documentElement.style.setProperty('--busy-text', JSON.stringify(t('common.busy')));
    initLanguageMenu();
    document.documentElement.removeAttribute('data-i18n-pending');
    initTabs((tool) => void start(tool));
  });

if (new URLSearchParams(location.search).has('diag')) {
  window.addEventListener('load', () => setTimeout(() => void import('./diag').then((m) => m.runDiag()), 300));
}

/** 测试用：等某个工具初始化完成。 */
export const ready = (tool: string) => i18nReady.then(() => start(tool));
