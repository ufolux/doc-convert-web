import { $, toast, isPdf, wireDrop, withBusy, moveById, makeSortable, iconButton, moveButtons } from '../ui';
import { t } from '../i18n';
import { openDoc, closeDoc, renderThumb, type PdfjsDoc } from '../lib/render';
import { saveBlob, toBlob, baseName, formatSize } from '../lib/download';
import { normalizeAngle } from '../converters/angle';
import { runInWorker } from '../workers/client';

interface PageItem {
  id: number;
  /** 原文档里的页码，从 0 开始。 */
  index: number;
  rotate: number;
  thumb?: HTMLCanvasElement;
}

export function init(): void {
  const panel = $('panel-organize');
  panel.innerHTML = `
    <h1 class="tool-title">${t('organize.title')}</h1>
    <label class="drop" id="org-drop">
      <input type="file" id="org-input" accept="application/pdf,.pdf" hidden />
      <strong>${t('split.drop')}</strong>
      <span>${t('organize.dropHint')}</span>
    </label>
    <div id="org-body" hidden>
      <div class="split-file"><span id="org-name"></span><button class="ghost" id="org-reset">${t('common.changeFile')}</button></div>
      <div class="toolbar">
        <button class="ghost" id="org-rot-left">${t('organize.rotateAllLeft')}</button>
        <button class="ghost" id="org-rot-right">${t('organize.rotateAllRight')}</button>
        <button class="ghost" id="org-reverse">${t('organize.reverse')}</button>
        <button class="ghost" id="org-restore">${t('organize.restore')}</button>
      </div>
      <ol class="file-list pages-list" id="org-list"></ol>
      <div class="actions">
        <span id="org-summary" class="muted"></span>
        <button class="primary" id="org-run">${t('organize.run')}</button>
      </div>
    </div>`;

  let doc: PdfjsDoc | null = null;
  let file: File | null = null;
  let bytes: ArrayBuffer | null = null;
  let items: PageItem[] = [];
  let original: PageItem[] = [];
  const drag = { dragId: null as number | null };
  const list = $<HTMLOListElement>('org-list');
  const run = $<HTMLButtonElement>('org-run');

  function move(id: number, to: number): void {
    items = moveById(items, id, to);
    render();
  }

  function render(): void {
    list.replaceChildren(
      ...items.map((item, idx) => {
        const li = document.createElement('li');
        li.className = 'file-card page-card';
        const order = document.createElement('span');
        order.className = 'order';
        order.textContent = String(idx + 1);
        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        if (item.thumb) {
          thumb.append(item.thumb);
          // 横过来时按缩略图框的宽度缩小，避免溢出
          const h = parseFloat(item.thumb.style.height) || 170;
          const scale = item.rotate % 180 ? Math.min(1, 130 / h) : 1;
          item.thumb.style.transform = `rotate(${item.rotate}deg) scale(${scale})`;
        } else thumb.textContent = '…';
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = item.rotate ? t('organize.origPageRotated', { n: item.index + 1, deg: item.rotate }) : t('organize.origPage', { n: item.index + 1 });
        const tools = document.createElement('div');
        tools.className = 'card-tools';
        const rot = (d: number) => () => {
          item.rotate = normalizeAngle(item.rotate + d);
          render();
        };
        tools.append(
          iconButton('↺', t('organize.rotateLeft'), rot(-90)),
          iconButton('↻', t('organize.rotateRight'), rot(90)),
          ...moveButtons(
            () => move(item.id, idx - 1),
            () => move(item.id, idx + 2),
            () => {
              items = items.filter((i) => i.id !== item.id);
              render();
            },
            idx === 0,
            idx === items.length - 1,
            'organize.deletePage',
          ),
        );
        li.append(order, thumb, meta, tools);
        makeSortable(li, item.id, idx, list, drag, move);
        return li;
      }),
    );
    const removed = original.length - items.length;
    $('org-summary').textContent = removed
      ? t('organize.summaryRemoved', { kept: t('common.pages', { n: items.length }), removed: t('common.pages', { n: removed }) })
      : t('organize.summary', { kept: t('common.pages', { n: items.length }) });
    run.disabled = items.length === 0;
  }

  async function reset(): Promise<void> {
    if (doc) await closeDoc(doc);
    doc = null;
    file = null;
    bytes = null;
    items = original = [];
    list.replaceChildren();
    $('org-body').hidden = true;
    $('org-drop').hidden = false;
  }

  wireDrop($('org-drop'), $<HTMLInputElement>('org-input'), async (files) => {
    const f = files.find(isPdf);
    if (!f) {
      if (files.length) toast(t('common.choosePdf'), true);
      return;
    }
    let d: PdfjsDoc;
    const buf = await f.arrayBuffer();
    try {
      d = await openDoc(buf);
    } catch (e) {
      toast(t(e instanceof Error && e.name === 'PasswordException' ? 'common.pdfLocked' : 'common.pdfUnreadable', { name: f.name }), true);
      return;
    }
    await reset();
    doc = d;
    file = f;
    bytes = buf;
    original = Array.from({ length: d.numPages }, (_, i) => ({ id: i + 1, index: i, rotate: 0 }));
    items = original.map((o) => ({ ...o }));
    $('org-name').textContent = t('common.fileMeta', { name: f.name, pages: t('common.pages', { n: d.numPages }), size: formatSize(f.size) });
    $('org-drop').hidden = true;
    $('org-body').hidden = false;
    render();
    // 依次渲染缩略图，共用同一个 canvas 对象，旋转和排序时不用重画
    const thumbs = new Map<number, HTMLCanvasElement>();
    for (const o of original) {
      if (doc !== d) return;
      try {
        thumbs.set(o.index, await renderThumb(d, o.index, 120));
      } catch {
        continue;
      }
      for (const it of [...items, ...original]) if (it.index === o.index) it.thumb = thumbs.get(o.index);
      render();
    }
  });

  $('org-reset').addEventListener('click', () => void reset());
  $('org-rot-left').addEventListener('click', () => {
    items.forEach((i) => (i.rotate = normalizeAngle(i.rotate - 90)));
    render();
  });
  $('org-rot-right').addEventListener('click', () => {
    items.forEach((i) => (i.rotate = normalizeAngle(i.rotate + 90)));
    render();
  });
  $('org-reverse').addEventListener('click', () => {
    items = items.slice().reverse();
    render();
  });
  $('org-restore').addEventListener('click', () => {
    items = original.map((o) => ({ ...o, rotate: 0 }));
    render();
  });

  run.addEventListener('click', () =>
    withBusy(run, t('organize.busy'), async () => {
      if (!bytes || !file) return;
      const out = await runInWorker('organize', [bytes, items.map((i) => ({ index: i.index, rotate: i.rotate })), file.name]);
      const name = t('organize.fileName', { base: baseName(file.name) });
      saveBlob(toBlob(out), name);
      toast(t('organize.done', { pages: t('common.pages', { n: items.length }), name }));
    }),
  );
}
