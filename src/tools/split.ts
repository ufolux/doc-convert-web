import { parseRanges, chunkPages, describePages } from '../converters/ranges';
import { openDoc, renderThumb, closeDoc, type PdfjsDoc } from '../lib/render';
import { saveBlob, toBlob, zipFiles, baseName, formatSize } from '../lib/download';
import { $, toast, errMsg, isPdf, wireDrop, withBusy } from '../ui';
import { runInWorker } from '../workers/client';

export function init(): void {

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
      const outs = await runInWorker('split', [split.bytes, groups, split.file.name]);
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
}
