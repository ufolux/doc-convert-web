import { parseRanges, chunkPages, describePages } from '../converters/ranges';
import { openDoc, renderThumb, closeDoc, type PdfjsDoc } from '../lib/render';
import { saveBlob, toBlob, zipFiles, baseName, formatSize } from '../lib/download';
import { $, toast, errMsg, isPdf, wireDrop, withBusy } from '../ui';
import { runInWorker } from '../workers/client';
import { t } from '../i18n';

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
      const shown = groups.slice(0, 6).map((g) => t('split.previewPart', { pages: describePages(g) })).join(t('split.previewSep'));
      preview.textContent = t('split.preview', { n: groups.length, list: shown + (groups.length > 6 ? ' …' : '') });
      preview.classList.remove('bad');
      splitRun.disabled = false;
    } catch (e) {
      preview.textContent = rangesInput.value.trim() || mode() !== 'ranges' ? errMsg(e) : t('split.pickHint');
      preview.classList.toggle('bad', !!rangesInput.value.trim() || mode() !== 'ranges');
      splitRun.disabled = true;
    }
    pagesEl.querySelectorAll<HTMLElement>('.page').forEach((el) => {
      const p = Number(el.dataset.page);
      const g = pageGroup.get(p);
      el.classList.toggle('sel', g !== undefined);
      el.querySelector('.group')!.textContent = g !== undefined ? t('split.toFile', { n: g }) : '';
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
      if (files.length) toast(t('common.choosePdf'), true);
      return;
    }
    try {
      const bytes = await file.arrayBuffer();
      const doc = await openDoc(bytes);
      await resetSplit();
      split = { file, bytes, doc, pageCount: doc.numPages };
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      toast(t(name === 'PasswordException' ? 'common.pdfLocked' : 'common.pdfUnreadable', { name: file.name }), true);
      return;
    }
    $('split-name').textContent = t('common.fileMeta', { name: split.file.name, pages: t('common.pages', { n: split.pageCount }), size: formatSize(split.file.size) });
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
        el.innerHTML = `<div class="thumb">…</div><div></div><div class="group"></div>`;
        el.children[1].textContent = t('common.pageN', { n: p + 1 });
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
    withBusy(splitRun, t('split.busy'), async () => {
      if (!split) return;
      const groups = currentGroups();
      const outs = await runInWorker('split', [split.bytes, groups, split.file.name]);
      const base = baseName(split.file.name);
      const files = outs.map((bytes, i) => ({
        name: t('split.fileName', { base, idx: String(i + 1).padStart(String(outs.length).length, '0'), pages: describePages(groups[i]) }),
        bytes,
      }));
      clearResults();
      if (files.length === 1) {
        saveBlob(toBlob(files[0].bytes), files[0].name);
        toast(t('split.doneOne', { name: files[0].name }));
        return;
      }
      const zip = await zipFiles(files);
      const zipName = t('split.zipName', { base });
      saveBlob(zip, zipName);
      toast(t('split.doneMany', { n: files.length, name: zipName }));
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
