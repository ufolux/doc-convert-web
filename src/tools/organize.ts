import { $, toast, isPdf, wireDrop, withBusy, moveById, makeSortable, iconButton } from '../ui';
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
    <h1 class="tool-title">整理 PDF 页面</h1>
    <label class="drop" id="org-drop">
      <input type="file" id="org-input" accept="application/pdf,.pdf" hidden />
      <strong>拖入一个 PDF，或点击选择</strong>
      <span>旋转、删除、拖动调整页面顺序</span>
    </label>
    <div id="org-body" hidden>
      <div class="split-file"><span id="org-name"></span><button class="ghost" id="org-reset">换一个文件</button></div>
      <div class="toolbar">
        <button class="ghost" id="org-rot-left">全部向左转</button>
        <button class="ghost" id="org-rot-right">全部向右转</button>
        <button class="ghost" id="org-reverse">倒序</button>
        <button class="ghost" id="org-restore">恢复原样</button>
      </div>
      <ol class="file-list pages-list" id="org-list"></ol>
      <div class="actions">
        <span id="org-summary" class="muted"></span>
        <button class="primary" id="org-run">保存并下载</button>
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
        meta.textContent = `原第 ${item.index + 1} 页${item.rotate ? ` · 旋转 ${item.rotate}°` : ''}`;
        const tools = document.createElement('div');
        tools.className = 'card-tools';
        const rot = (d: number) => () => {
          item.rotate = normalizeAngle(item.rotate + d);
          render();
        };
        tools.append(
          iconButton('↺', '向左转 90°', rot(-90)),
          iconButton('↻', '向右转 90°', rot(90)),
          iconButton('←', '前移', () => move(item.id, idx - 1), idx === 0),
          iconButton('→', '后移', () => move(item.id, idx + 2), idx === items.length - 1),
          iconButton('✕', '删除这一页', () => {
            items = items.filter((i) => i.id !== item.id);
            render();
          }, false, 'remove'),
        );
        li.append(order, thumb, meta, tools);
        makeSortable(li, item.id, idx, list, drag, move);
        return li;
      }),
    );
    const removed = original.length - items.length;
    $('org-summary').textContent = `保留 ${items.length} 页${removed ? `，删除 ${removed} 页` : ''}`;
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
      if (files.length) toast('请选择 PDF 文件', true);
      return;
    }
    let d: PdfjsDoc;
    const buf = await f.arrayBuffer();
    try {
      d = await openDoc(buf);
    } catch (e) {
      toast(e instanceof Error && e.name === 'PasswordException' ? `“${f.name}”设置了密码，暂时无法处理` : `无法读取“${f.name}”`, true);
      return;
    }
    await reset();
    doc = d;
    file = f;
    bytes = buf;
    original = Array.from({ length: d.numPages }, (_, i) => ({ id: i + 1, index: i, rotate: 0 }));
    items = original.map((o) => ({ ...o }));
    $('org-name').textContent = `${f.name} · ${d.numPages} 页 · ${formatSize(f.size)}`;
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
    withBusy(run, '正在保存…', async () => {
      if (!bytes || !file) return;
      const out = await runInWorker('organize', [bytes, items.map((i) => ({ index: i.index, rotate: i.rotate })), file.name]);
      const name = `${baseName(file.name)}_整理.pdf`;
      saveBlob(toBlob(out), name);
      toast(`已保存 ${items.length} 页，生成 ${name}`);
    }),
  );
}
