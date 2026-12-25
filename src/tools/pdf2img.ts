import { $, toast, isPdf, wireDrop, withBusy, errMsg } from '../ui';
import { t } from '../i18n';
import { openDoc, closeDoc, type PdfjsDoc } from '../lib/render';
import { parseRanges } from '../converters/ranges';
import { saveBlob, zipFiles, baseName, formatSize } from '../lib/download';

/** 浏览器单个画布的安全上限，超过会画不出来。 */
const MAX_CANVAS_PIXELS = 16_000_000;

export function init(): void {
  const panel = $('panel-pdf2img');
  panel.innerHTML = `
    <h1 class="tool-title">${t('pdf2img.title')}</h1>
    <label class="drop" id="p2i-drop">
      <input type="file" id="p2i-input" accept="application/pdf,.pdf" hidden />
      <strong>${t('split.drop')}</strong>
      <span>${t('pdf2img.dropHint')}</span>
    </label>
    <div id="p2i-body" hidden>
      <div class="split-file"><span id="p2i-name"></span><button class="ghost" id="p2i-reset">${t('common.changeFile')}</button></div>
      <div class="form-grid">
        <label>${t('pdf2img.format')}
          <select id="p2i-format">
            <option value="image/png">${t('pdf2img.png')}</option>
            <option value="image/jpeg">${t('pdf2img.jpg')}</option>
          </select>
        </label>
        <label>${t('pdf2img.dpi')}
          <select id="p2i-dpi">
            <option value="72">${t('pdf2img.dpi72')}</option>
            <option value="150" selected>${t('pdf2img.dpi150')}</option>
            <option value="300">${t('pdf2img.dpi300')}</option>
          </select>
        </label>
        <label id="p2i-quality-wrap" hidden>${t('pdf2img.quality')}
          <input type="range" id="p2i-quality" min="50" max="100" value="90" />
          <output id="p2i-quality-out">90</output>
        </label>
        <label>${t('pdf2img.pages')}
          <input type="text" id="p2i-ranges" placeholder="${t('pdf2img.pagesPlaceholder')}" autocomplete="off" />
        </label>
      </div>
      <p id="p2i-preview" class="preview"></p>
      <div class="actions">
        <button class="primary" id="p2i-run">${t('pdf2img.run')}</button>
      </div>
      <div class="progress" id="p2i-progress" hidden><div></div></div>
    </div>`;

  let doc: PdfjsDoc | null = null;
  let file: File | null = null;
  const format = $<HTMLSelectElement>('p2i-format');
  const dpi = $<HTMLSelectElement>('p2i-dpi');
  const quality = $<HTMLInputElement>('p2i-quality');
  const ranges = $<HTMLInputElement>('p2i-ranges');
  const preview = $('p2i-preview');
  const run = $<HTMLButtonElement>('p2i-run');
  const progress = $('p2i-progress');

  function pages(): number[] {
    if (!doc) return [];
    if (!ranges.value.trim()) return Array.from({ length: doc.numPages }, (_, i) => i);
    return [...new Set(parseRanges(ranges.value, doc.numPages).flat())];
  }

  function update(): void {
    $('p2i-quality-wrap').hidden = format.value !== 'image/jpeg';
    $('p2i-quality-out').textContent = quality.value;
    try {
      const n = pages().length;
      preview.textContent = t('pdf2img.preview', { n });
      preview.classList.remove('bad');
      run.disabled = n === 0;
    } catch (e) {
      preview.textContent = errMsg(e);
      preview.classList.add('bad');
      run.disabled = true;
    }
  }

  async function reset(): Promise<void> {
    if (doc) await closeDoc(doc);
    doc = null;
    file = null;
    $('p2i-body').hidden = true;
    $('p2i-drop').hidden = false;
  }

  wireDrop($('p2i-drop'), $<HTMLInputElement>('p2i-input'), async (files) => {
    const f = files.find(isPdf);
    if (!f) {
      if (files.length) toast(t('common.choosePdf'), true);
      return;
    }
    try {
      const d = await openDoc(await f.arrayBuffer());
      await reset();
      doc = d;
      file = f;
    } catch (e) {
      toast(t(e instanceof Error && e.name === 'PasswordException' ? 'common.pdfLocked' : 'common.pdfUnreadable', { name: f.name }), true);
      return;
    }
    $('p2i-name').textContent = t('common.fileMeta', { name: f.name, pages: t('common.pages', { n: doc.numPages }), size: formatSize(f.size) });
    $('p2i-drop').hidden = true;
    $('p2i-body').hidden = false;
    ranges.value = '';
    update();
  });
  $('p2i-reset').addEventListener('click', () => void reset());
  [format, dpi, quality].forEach((el) => el.addEventListener('input', update));
  ranges.addEventListener('input', update);

  run.addEventListener('click', () =>
    withBusy(run, t('pdf2img.busy'), async () => {
      if (!doc || !file) return;
      const list = pages();
      const type = format.value;
      const ext = type === 'image/png' ? 'png' : 'jpg';
      const scale = Number(dpi.value) / 72;
      const base = baseName(file.name);
      const width = String(doc.numPages).length;
      const out: { name: string; bytes: Uint8Array }[] = [];
      progress.hidden = false;
      const bar = progress.firstElementChild as HTMLElement;
      let shrunk = false;
      for (const [k, p] of list.entries()) {
        bar.style.width = `${(k / list.length) * 100}%`;
        const page = await doc.getPage(p + 1);
        let vp = page.getViewport({ scale });
        if (vp.width * vp.height > MAX_CANVAS_PIXELS) {
          vp = page.getViewport({ scale: scale * Math.sqrt(MAX_CANVAS_PIXELS / (vp.width * vp.height)) });
          shrunk = true;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        const ctx = canvas.getContext('2d')!;
        // JPG 没有透明通道，先铺白底
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        const blob = await new Promise<Blob>((res, rej) =>
          canvas.toBlob((b) => (b ? res(b) : rej(new Error(t('pdf2img.encodeFailed')))), type, Number(quality.value) / 100),
        );
        out.push({ name: t('pdf2img.fileName', { base, n: String(p + 1).padStart(width, '0'), ext }), bytes: new Uint8Array(await blob.arrayBuffer()) });
        canvas.width = canvas.height = 0;
      }
      bar.style.width = '100%';
      if (out.length === 1) {
        saveBlob(new Blob([out[0].bytes as Uint8Array<ArrayBuffer>], { type }), out[0].name);
      } else {
        saveBlob(await zipFiles(out), t('pdf2img.zipName', { base }));
      }
      setTimeout(() => (progress.hidden = true), 800);
      toast(t('pdf2img.done', { n: out.length }) + (shrunk ? t('pdf2img.shrunk') : ''));
    }),
  );
}
