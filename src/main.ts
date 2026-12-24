import './style.css';
import { mergePdfs, splitPdf, PdfError } from './lib/pdf';
import { parseRanges, chunkPages, describePages, RangeError } from './lib/ranges';
import { openDoc, renderThumb, closeDoc, type PdfjsDoc } from './lib/render';
import { saveBlob, toBlob, zipFiles, baseName, formatSize } from './lib/download';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/* ---------- 通用 ---------- */

let toastTimer: number | undefined;
function toast(msg: string, error = false): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), error ? 6000 : 3000);
}

function errMsg(e: unknown): string {
  if (e instanceof PdfError || e instanceof RangeError) return e.message;
  console.error(e);
  return '处理失败：' + (e instanceof Error ? e.message : String(e));
}

function isPdf(f: File): boolean {
  return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
}

function wireDrop(zone: HTMLElement, input: HTMLInputElement, onFiles: (files: File[]) => void): void {
  input.addEventListener('change', () => {
    onFiles([...(input.files ?? [])]);
    input.value = '';
  });
  zone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    zone.classList.remove('over');
    onFiles([...e.dataTransfer.files]);
  });
}

// 拖到页面其他位置时不要让浏览器直接打开 PDF
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

async function withBusy<T>(btn: HTMLButtonElement, label: string, fn: () => Promise<T>): Promise<T | undefined> {
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    return await fn();
  } catch (e) {
    toast(errMsg(e), true);
    return undefined;
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
}

/* ---------- 标签页 ---------- */

const tabs = [
  { tab: $('tab-merge'), panel: $('panel-merge') },
  { tab: $('tab-split'), panel: $('panel-split') },
];
for (const t of tabs) {
  t.tab.addEventListener('click', () => {
    for (const o of tabs) {
      const on = o === t;
      o.tab.setAttribute('aria-selected', String(on));
      o.panel.hidden = !on;
    }
  });
}

/* ---------- 合并 ---------- */

interface MergeItem {
  id: number;
  file: File;
  bytes: ArrayBuffer;
  pages?: number;
  error?: string;
  thumb?: HTMLCanvasElement;
}

let mergeItems: MergeItem[] = [];
let nextId = 1;
let dragId: number | null = null;

const mergeList = $<HTMLOListElement>('merge-list');
const mergeRun = $<HTMLButtonElement>('merge-run');
const mergeClear = $<HTMLButtonElement>('merge-clear');

async function addMergeFiles(files: File[]): Promise<void> {
  const pdfs = files.filter(isPdf);
  if (pdfs.length < files.length) toast('已忽略不是 PDF 的文件', true);
  for (const file of pdfs) {
    const item: MergeItem = { id: nextId++, file, bytes: await file.arrayBuffer() };
    mergeItems.push(item);
    renderMerge();
    openDoc(item.bytes)
      .then(async (doc) => {
        item.pages = doc.numPages;
        renderMerge();
        item.thumb = await renderThumb(doc, 0, 150);
        await closeDoc(doc);
      })
      .catch((e: unknown) => {
        const name = e instanceof Error ? e.name : '';
        item.error = name === 'PasswordException' ? '设置了密码，无法处理' : '无法读取这个 PDF';
      })
      .finally(renderMerge);
  }
}

function moveItem(id: number, toIndex: number): void {
  const from = mergeItems.findIndex((i) => i.id === id);
  if (from < 0) return;
  const [item] = mergeItems.splice(from, 1);
  mergeItems.splice(toIndex > from ? toIndex - 1 : toIndex, 0, item);
  renderMerge();
}

function renderMerge(): void {
  mergeList.replaceChildren(
    ...mergeItems.map((item, idx) => {
      const li = document.createElement('li');
      li.className = 'file-card';
      li.draggable = true;
      li.dataset.id = String(item.id);

      const order = document.createElement('span');
      order.className = 'order';
      order.textContent = String(idx + 1);

      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      if (item.thumb) thumb.append(item.thumb);
      else thumb.textContent = item.error ? '⚠️' : '…';

      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = item.file.name;
      name.title = item.file.name;

      const meta = document.createElement('div');
      meta.className = item.error ? 'err' : 'meta';
      meta.textContent = item.error ?? `${item.pages ?? '?'} 页 · ${formatSize(item.file.size)}`;

      const tools = document.createElement('div');
      tools.className = 'card-tools';
      const mk = (text: string, title: string, onClick: () => void, disabled = false, cls = '') => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.title = title;
        b.disabled = disabled;
        if (cls) b.className = cls;
        b.addEventListener('click', onClick);
        return b;
      };
      tools.append(
        mk('←', '前移', () => moveItem(item.id, idx - 1), idx === 0),
        mk('→', '后移', () => moveItem(item.id, idx + 2), idx === mergeItems.length - 1),
        mk('✕', '移除', () => {
          mergeItems = mergeItems.filter((i) => i.id !== item.id);
          renderMerge();
        }, false, 'remove'),
      );

      li.append(order, thumb, name, meta, tools);

      li.addEventListener('dragstart', (e) => {
        dragId = item.id;
        li.classList.add('dragging');
        e.dataTransfer?.setData('text/plain', String(item.id));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      li.addEventListener('dragend', () => {
        dragId = null;
        li.classList.remove('dragging');
        mergeList.querySelectorAll('.drop-before,.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      });
      li.addEventListener('dragover', (e) => {
        if (dragId === null || dragId === item.id) return;
        e.preventDefault();
        const r = li.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        li.classList.toggle('drop-after', after);
        li.classList.toggle('drop-before', !after);
      });
      li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
      li.addEventListener('drop', (e) => {
        if (dragId === null) return;
        e.preventDefault();
        e.stopPropagation();
        const after = li.classList.contains('drop-after');
        moveItem(dragId, after ? idx + 1 : idx);
      });
      return li;
    }),
  );

  const valid = mergeItems.filter((i) => !i.error);
  const total = valid.reduce((s, i) => s + (i.pages ?? 0), 0);
  $('merge-summary').textContent = mergeItems.length
    ? `${mergeItems.length} 个文件，共 ${total} 页`
    : '';
  mergeRun.disabled = valid.length < 2;
  mergeRun.title = valid.length < 2 ? '至少需要两个可用的 PDF' : '';
  mergeClear.disabled = mergeItems.length === 0;
}

wireDrop($('merge-drop'), $<HTMLInputElement>('merge-input'), addMergeFiles);

mergeClear.addEventListener('click', () => {
  mergeItems = [];
  renderMerge();
});

mergeRun.addEventListener('click', () =>
  withBusy(mergeRun, '正在合并…', async () => {
    const usable = mergeItems.filter((i) => !i.error);
    const out = await mergePdfs(usable.map((i) => ({ name: i.file.name, bytes: i.bytes })));
    const name = `${baseName(usable[0].file.name)}_合并.pdf`;
    saveBlob(toBlob(out), name);
    toast(`已合并 ${usable.length} 个文件，生成 ${name}`);
  }),
);

renderMerge();

/* ---------- 拆分 ---------- */

interface SplitState {
  file: File;
  bytes: ArrayBuffer;
  doc: PdfjsDoc;
  pageCount: number;
}

let split: SplitState | null = null;
let thumbObserver: IntersectionObserver | null = null;

const splitBody = $('split-body');
const splitDrop = $('split-drop');
const rangesInput = $<HTMLInputElement>('split-ranges');
const togetherBox = $<HTMLInputElement>('split-together');
const chunkInput = $<HTMLInputElement>('split-chunk');
const preview = $('split-preview');
const pagesEl = $('split-pages');
const splitRun = $<HTMLButtonElement>('split-run');
const results = $<HTMLUListElement>('split-results');

function mode(): 'ranges' | 'each' | 'chunk' {
  const r = [...document.querySelectorAll<HTMLInputElement>('input[name="mode"]')].find((el) => el.checked);
  return (r?.value ?? 'ranges') as 'ranges' | 'each' | 'chunk';
}

function currentGroups(): number[][] {
  if (!split) return [];
  const n = split.pageCount;
  switch (mode()) {
    case 'each':
      return chunkPages(n, 1);
    case 'chunk':
      return chunkPages(n, Number(chunkInput.value));
    case 'ranges': {
      const groups = parseRanges(rangesInput.value, n);
      return togetherBox.checked ? [groups.flat()] : groups;
    }
  }
}

function updatePreview(): void {
  if (!split) return;
  document.querySelectorAll<HTMLElement>('.mode-opts').forEach((el) => {
    el.hidden = el.dataset.mode !== mode();
  });
  const pageGroup = new Map<number, number>();
  try {
    const groups = currentGroups();
    groups.forEach((g, gi) => g.forEach((p) => pageGroup.has(p) || pageGroup.set(p, gi + 1)));
    const shown = groups.slice(0, 6).map((g) => `第 ${describePages(g)} 页`).join('；');
    preview.textContent = `将生成 ${groups.length} 个文件：${shown}${groups.length > 6 ? ' …' : ''}`;
    preview.classList.remove('bad');
    splitRun.disabled = false;
  } catch (e) {
    preview.textContent = rangesInput.value.trim() || mode() !== 'ranges' ? errMsg(e) : '输入页码范围，或点击下面的缩略图选页';
    preview.classList.toggle('bad', !!rangesInput.value.trim() || mode() !== 'ranges');
    splitRun.disabled = true;
  }
  pagesEl.querySelectorAll<HTMLElement>('.page').forEach((el) => {
    const p = Number(el.dataset.page);
    const g = pageGroup.get(p);
    el.classList.toggle('sel', g !== undefined);
    el.querySelector('.group')!.textContent = g !== undefined ? `→ 文件 ${g}` : '';
  });
}

/** 点击缩略图：在“按页码范围”模式下增删这一页。 */
function togglePage(p: number): void {
  if (!split) return;
  const radio = document.querySelector<HTMLInputElement>('input[name="mode"][value="ranges"]')!;
  if (!radio.checked) {
    radio.checked = true;
    rangesInput.value = '';
  }
  let groups: number[][] = [];
  try {
    groups = rangesInput.value.trim() ? parseRanges(rangesInput.value, split.pageCount) : [];
  } catch {
    groups = [];
  }
  const set = new Set(groups.flat());
  if (set.has(p)) {
    groups = groups.map((g) => g.filter((x) => x !== p)).filter((g) => g.length);
  } else {
    groups.push([p]);
  }
  // 重新整理：把单页合并成连续区间，保持用户写的顺序
  const parts: string[] = [];
  for (const g of groups) parts.push(describePages(g).replace(/,/g, ', '));
  rangesInput.value = parts.join(', ');
  updatePreview();
}

async function loadSplit(files: File[]): Promise<void> {
  const file = files.find(isPdf);
  if (!file) {
    if (files.length) toast('请选择 PDF 文件', true);
    return;
  }
  try {
    const bytes = await file.arrayBuffer();
    const doc = await openDoc(bytes);
    await resetSplit();
    split = { file, bytes, doc, pageCount: doc.numPages };
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    toast(name === 'PasswordException' ? `“${file.name}”设置了密码，暂时无法处理` : `无法读取“${file.name}”`, true);
    return;
  }
  $('split-name').textContent = `${split.file.name} · ${split.pageCount} 页 · ${formatSize(split.file.size)}`;
  splitDrop.hidden = true;
  splitBody.hidden = false;
  clearResults();
  rangesInput.value = '';

  const doc = split.doc;
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target as HTMLElement;
        thumbObserver?.unobserve(el);
        renderThumb(doc, Number(el.dataset.page), 100)
          .then((c) => el.querySelector('.thumb')!.replaceChildren(c))
          .catch(() => (el.querySelector('.thumb')!.textContent = '⚠️'));
      }
    },
    { rootMargin: '300px' },
  );
  pagesEl.replaceChildren(
    ...Array.from({ length: split.pageCount }, (_, p) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'page';
      el.dataset.page = String(p);
      el.innerHTML = `<div class="thumb">…</div><div>第 ${p + 1} 页</div><div class="group"></div>`;
      el.addEventListener('click', () => togglePage(p));
      thumbObserver!.observe(el);
      return el;
    }),
  );
  updatePreview();
}

function clearResults(): void {
  results.querySelectorAll('a').forEach((a) => URL.revokeObjectURL(a.href));
  results.replaceChildren();
}

async function resetSplit(): Promise<void> {
  thumbObserver?.disconnect();
  thumbObserver = null;
  if (split) await closeDoc(split.doc);
  split = null;
  pagesEl.replaceChildren();
  clearResults();
  splitBody.hidden = true;
  splitDrop.hidden = false;
}

wireDrop(splitDrop, $<HTMLInputElement>('split-input'), loadSplit);
$('split-reset').addEventListener('click', () => void resetSplit());
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', updatePreview));
rangesInput.addEventListener('input', updatePreview);
togetherBox.addEventListener('change', updatePreview);
chunkInput.addEventListener('input', updatePreview);

splitRun.addEventListener('click', () =>
  withBusy(splitRun, '正在拆分…', async () => {
    if (!split) return;
    const groups = currentGroups();
    const outs = await splitPdf(split.bytes, groups, split.file.name);
    const base = baseName(split.file.name);
    const files = outs.map((bytes, i) => ({
      name: `${base}_${String(i + 1).padStart(String(outs.length).length, '0')}_第${describePages(groups[i])}页.pdf`,
      bytes,
    }));
    clearResults();
    if (files.length === 1) {
      saveBlob(toBlob(files[0].bytes), files[0].name);
      toast(`已生成 ${files[0].name}`);
      return;
    }
    const zip = await zipFiles(files);
    saveBlob(zip, `${base}_拆分.zip`);
    toast(`已拆成 ${files.length} 个文件，打包为 ${base}_拆分.zip`);
    // 同时给出单个文件的下载链接
    for (const f of files) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(toBlob(f.bytes));
      a.download = f.name;
      a.textContent = f.name;
      li.append(a, document.createTextNode(` · ${formatSize(f.bytes.length)}`));
      results.append(li);
    }
  }),
);
