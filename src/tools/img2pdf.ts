import { $, toast, wireDrop, withBusy, moveById, makeSortable, moveButtons } from '../ui';
import { t } from '../i18n';
import { saveBlob, toBlob, formatSize } from '../lib/download';
import { jpegOrientation, sniffImage } from '../converters/image-info';
import type { ImageInput, LayoutOptions, PageSizeKey, Orientation } from '../converters/images';
import { runInWorker } from '../workers/client';
import { UserError } from '../converters/errors';

interface ImgItem {
  id: number;
  file: File;
  url: string;
  prepared?: Promise<ImageInput>;
}

const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif';

/**
 * 把图片整理成 PDF 能直接嵌入的格式：
 * JPEG 和 PNG 原样使用（不重新压缩），其他格式或带 EXIF 旋转的照片先画到画布上再导出。
 */
async function prepare(file: File): Promise<ImageInput> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  const bitmap = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) throw new UserError('img2pdf.unreadable', { name: file.name });
  const { width, height } = bitmap;
  if (kind === 'png' || (kind === 'jpeg' && jpegOrientation(bytes) === 1)) {
    bitmap.close();
    return { name: file.name, bytes, kind, width, height };
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  const asJpeg = kind === 'jpeg';
  if (asJpeg) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvas.convertToBlob(asJpeg ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
  return { name: file.name, bytes: new Uint8Array(await blob.arrayBuffer()), kind: asJpeg ? 'jpeg' : 'png', width, height };
}

export function init(): void {
  const panel = $('panel-img2pdf');
  panel.innerHTML = `
    <h1 class="tool-title">${t('img2pdf.title')}</h1>
    <label class="drop" id="i2p-drop">
      <input type="file" id="i2p-input" accept="${ACCEPT}" multiple hidden />
      <strong>${t('img2pdf.drop')}</strong>
      <span>${t('img2pdf.dropHint')}</span>
    </label>
    <div class="form-grid" id="i2p-opts">
      <label>${t('img2pdf.paper')}
        <select id="i2p-size">
          <option value="a4" selected>A4</option>
          <option value="letter">Letter</option>
          <option value="a5">A5</option>
          <option value="fit">${t('img2pdf.paperFit')}</option>
        </select>
      </label>
      <label>${t('img2pdf.orientation')}
        <select id="i2p-orient">
          <option value="auto" selected>${t('img2pdf.orientAuto')}</option>
          <option value="portrait">${t('img2pdf.portrait')}</option>
          <option value="landscape">${t('img2pdf.landscape')}</option>
        </select>
      </label>
      <label>${t('img2pdf.margin')}
        <select id="i2p-margin">
          <option value="0">${t('img2pdf.marginNone')}</option>
          <option value="20" selected>${t('img2pdf.marginSmall')}</option>
          <option value="40">${t('img2pdf.marginLarge')}</option>
        </select>
      </label>
    </div>
    <ol class="file-list" id="i2p-list"></ol>
    <div class="actions">
      <span id="i2p-summary" class="muted"></span>
      <button class="ghost" id="i2p-clear" disabled>${t('common.clear')}</button>
      <button class="primary" id="i2p-run" disabled>${t('img2pdf.run')}</button>
    </div>`;

  let items: ImgItem[] = [];
  let nextId = 1;
  const drag = { dragId: null as number | null };
  const list = $<HTMLOListElement>('i2p-list');
  const run = $<HTMLButtonElement>('i2p-run');
  const clear = $<HTMLButtonElement>('i2p-clear');

  function move(id: number, to: number): void {
    items = moveById(items, id, to);
    render();
  }

  function remove(id: number): void {
    const it = items.find((i) => i.id === id);
    if (it) URL.revokeObjectURL(it.url);
    items = items.filter((i) => i.id !== id);
    render();
  }

  function render(): void {
    list.replaceChildren(
      ...items.map((item, idx) => {
        const li = document.createElement('li');
        li.className = 'file-card';
        const order = document.createElement('span');
        order.className = 'order';
        order.textContent = String(idx + 1);
        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        const img = document.createElement('img');
        img.src = item.url;
        img.alt = item.file.name;
        img.draggable = false;
        thumb.append(img);
        const name = document.createElement('div');
        name.className = 'name';
        name.textContent = item.file.name;
        name.title = item.file.name;
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = formatSize(item.file.size);
        const tools = document.createElement('div');
        tools.className = 'card-tools';
        tools.append(
          ...moveButtons(() => move(item.id, idx - 1), () => move(item.id, idx + 2), () => remove(item.id), idx === 0, idx === items.length - 1),
        );
        li.append(order, thumb, name, meta, tools);
        makeSortable(li, item.id, idx, list, drag, move);
        return li;
      }),
    );
    $('i2p-summary').textContent = items.length ? t('img2pdf.count', { n: items.length }) : '';
    run.disabled = items.length === 0;
    clear.disabled = items.length === 0;
  }

  wireDrop($('i2p-drop'), $<HTMLInputElement>('i2p-input'), (files) => {
    const imgs = files.filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name));
    if (imgs.length < files.length) toast(t('img2pdf.skipped'), true);
    for (const file of imgs) {
      const item: ImgItem = { id: nextId++, file, url: URL.createObjectURL(file) };
      item.prepared = prepare(file);
      item.prepared.catch(() => {});
      items.push(item);
    }
    render();
  });

  clear.addEventListener('click', () => {
    items.forEach((i) => URL.revokeObjectURL(i.url));
    items = [];
    render();
  });

  run.addEventListener('click', () =>
    withBusy(run, t('img2pdf.busy'), async () => {
      const opts: LayoutOptions = {
        pageSize: $<HTMLSelectElement>('i2p-size').value as PageSizeKey,
        orientation: $<HTMLSelectElement>('i2p-orient').value as Orientation,
        margin: Number($<HTMLSelectElement>('i2p-margin').value),
      };
      const inputs = await Promise.all(items.map((i) => i.prepared ?? prepare(i.file)));
      const out = await runInWorker('imagesToPdf', [inputs, opts]);
      const first = items[0].file.name.replace(/\.[^.]+$/, '') || 'images';
      const name = items.length === 1 ? `${first}.pdf` : t('img2pdf.fileNameMany', { first, total: items.length, more: items.length - 1 });
      saveBlob(toBlob(out), name);
      toast(t('img2pdf.done', { images: t('img2pdf.count', { n: items.length }), name }));
    }),
  );
}
