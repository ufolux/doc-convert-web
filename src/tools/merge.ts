import { openDoc, renderThumb, closeDoc } from '../lib/render';
import { saveBlob, toBlob, baseName, formatSize } from '../lib/download';
import { $, toast, isPdf, wireDrop, withBusy, moveById, makeSortable, iconButton } from '../ui';
import { runInWorker } from '../workers/client';

export function init(): void {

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
  const mergeDrag = { dragId: null as number | null };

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
    mergeItems = moveById(mergeItems, id, toIndex);
    renderMerge();
  }

  function renderMerge(): void {
    mergeList.replaceChildren(
      ...mergeItems.map((item, idx) => {
        const li = document.createElement('li');
        li.className = 'file-card';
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
        tools.append(
          iconButton('←', '前移', () => moveItem(item.id, idx - 1), idx === 0),
          iconButton('→', '后移', () => moveItem(item.id, idx + 2), idx === mergeItems.length - 1),
          iconButton('✕', '移除', () => {
            mergeItems = mergeItems.filter((i) => i.id !== item.id);
            renderMerge();
          }, false, 'remove'),
        );

        li.append(order, thumb, name, meta, tools);
        makeSortable(li, item.id, idx, mergeList, mergeDrag, moveItem);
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
      const out = await runInWorker('merge', [usable.map((i) => ({ name: i.file.name, bytes: i.bytes }))]);
      const name = `${baseName(usable[0].file.name)}_合并.pdf`;
      saveBlob(toBlob(out), name);
      toast(`已合并 ${usable.length} 个文件，生成 ${name}`);
    }),
  );

  renderMerge();
}
