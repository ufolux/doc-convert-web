import { $, toast, isPdf, wireDrop, withBusy } from '../ui';
import { openDoc, closeDoc, type PdfjsDoc } from '../lib/render';
import { parseRanges } from '../converters/ranges';
import { saveBlob, zipFiles, baseName, formatSize } from '../lib/download';

/** 浏览器单个画布的安全上限，超过会画不出来。 */
const MAX_CANVAS_PIXELS = 16_000_000;

export function init(): void {
  const panel = $('panel-pdf2img');
  panel.innerHTML = `
    <h1 class="tool-title">PDF 转图片</h1>
    <label class="drop" id="p2i-drop">
      <input type="file" id="p2i-input" accept="application/pdf,.pdf" hidden />
      <strong>拖入一个 PDF，或点击选择</strong>
      <span>每页导出为一张 PNG 或 JPG</span>
    </label>
    <div id="p2i-body" hidden>
      <div class="split-file"><span id="p2i-name"></span><button class="ghost" id="p2i-reset">换一个文件</button></div>
      <div class="form-grid">
        <label>格式
          <select id="p2i-format">
            <option value="image/png">PNG（无损）</option>
            <option value="image/jpeg">JPG（体积小）</option>
          </select>
        </label>
        <label>清晰度
          <select id="p2i-dpi">
            <option value="72">72 DPI（屏幕预览）</option>
            <option value="150" selected>150 DPI（常用）</option>
            <option value="300">300 DPI（打印）</option>
          </select>
        </label>
        <label id="p2i-quality-wrap" hidden>JPG 质量
          <input type="range" id="p2i-quality" min="50" max="100" value="90" />
          <output id="p2i-quality-out">90</output>
        </label>
        <label>页码范围
          <input type="text" id="p2i-ranges" placeholder="留空表示全部，例如 1-3, 5" autocomplete="off" />
        </label>
      </div>
      <p id="p2i-preview" class="preview"></p>
      <div class="actions">
        <button class="primary" id="p2i-run">导出图片</button>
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
      preview.textContent = `将导出 ${n} 张图片${n > 1 ? '，打包成 ZIP 下载' : ''}`;
      preview.classList.remove('bad');
      run.disabled = n === 0;
    } catch (e) {
      preview.textContent = e instanceof Error ? e.message : String(e);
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
      if (files.length) toast('请选择 PDF 文件', true);
      return;
    }
    try {
      const d = await openDoc(await f.arrayBuffer());
      await reset();
      doc = d;
      file = f;
    } catch (e) {
      toast(e instanceof Error && e.name === 'PasswordException' ? `“${f.name}”设置了密码，暂时无法处理` : `无法读取“${f.name}”`, true);
      return;
    }
    $('p2i-name').textContent = `${f.name} · ${doc.numPages} 页 · ${formatSize(f.size)}`;
    $('p2i-drop').hidden = true;
    $('p2i-body').hidden = false;
    ranges.value = '';
    update();
  });
  $('p2i-reset').addEventListener('click', () => void reset());
  [format, dpi, quality].forEach((el) => el.addEventListener('input', update));
  ranges.addEventListener('input', update);

  run.addEventListener('click', () =>
    withBusy(run, '正在导出…', async () => {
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
          canvas.toBlob((b) => (b ? res(b) : rej(new Error('图片编码失败'))), type, Number(quality.value) / 100),
        );
        out.push({ name: `${base}_第${String(p + 1).padStart(width, '0')}页.${ext}`, bytes: new Uint8Array(await blob.arrayBuffer()) });
        canvas.width = canvas.height = 0;
      }
      bar.style.width = '100%';
      if (out.length === 1) {
        saveBlob(new Blob([out[0].bytes as Uint8Array<ArrayBuffer>], { type }), out[0].name);
      } else {
        saveBlob(await zipFiles(out), `${base}_图片.zip`);
      }
      setTimeout(() => (progress.hidden = true), 800);
      toast(`已导出 ${out.length} 张图片${shrunk ? '（部分页面太大，已自动降低分辨率）' : ''}`);
    }),
  );
}
