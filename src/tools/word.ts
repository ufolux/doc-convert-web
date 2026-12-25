import { $, toast, wireDrop, withBusy } from '../ui';
import { saveBlob, formatSize } from '../lib/download';
import { runInWorker } from '../workers/client';
import type { WordResult } from '../converters/word';

export function init(): void {
  const panel = $('panel-word');
  panel.innerHTML = `
    <h1 class="tool-title">Word 转 HTML</h1>
    <label class="drop" id="w-drop">
      <input type="file" id="w-input" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden />
      <strong>拖入一个 .docx 文件，或点击选择</strong>
      <span>保留标题、列表、表格、粗斜体和图片，导出 HTML 或纯文本</span>
    </label>
    <div id="w-body" hidden>
      <div class="split-file"><span id="w-name"></span><button class="ghost" id="w-reset">换一个文件</button></div>
      <div class="actions left">
        <button class="primary" id="w-html">下载 HTML</button>
        <button class="ghost" id="w-txt">下载纯文本</button>
        <button class="ghost" id="w-copy">复制 HTML 代码</button>
      </div>
      <p id="w-warn" class="muted small" hidden></p>
      <iframe id="w-preview" class="doc-preview" title="转换结果预览" sandbox></iframe>
    </div>`;

  let result: WordResult | null = null;
  let base = 'document';

  async function load(files: File[]): Promise<void> {
    const f = files.find((x) => /\.docx$/i.test(x.name));
    if (!f) {
      if (files.some((x) => /\.doc$/i.test(x.name))) toast('暂不支持旧版 .doc，请先在 Word 里另存为 .docx', true);
      else if (files.length) toast('请选择 .docx 文件', true);
      return;
    }
    const drop = $('w-drop');
    drop.classList.add('busy');
    try {
      base = f.name.replace(/\.docx$/i, '') || 'document';
      result = await runInWorker('docxToHtml', [await f.arrayBuffer(), base]);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
      return;
    } finally {
      drop.classList.remove('busy');
    }
    $('w-name').textContent = `${f.name} · ${formatSize(f.size)}`;
    $<HTMLIFrameElement>('w-preview').srcdoc = result.html;
    const warn = $('w-warn');
    warn.hidden = result.warnings.length === 0;
    warn.textContent = result.warnings.length
      ? `有 ${result.warnings.length} 处格式没能完全保留（例如特殊样式或文本框），正文内容不受影响。`
      : '';
    drop.hidden = true;
    $('w-body').hidden = false;
  }

  wireDrop($('w-drop'), $<HTMLInputElement>('w-input'), (files) => void load(files));
  $('w-reset').addEventListener('click', () => {
    result = null;
    $<HTMLIFrameElement>('w-preview').srcdoc = '';
    $('w-body').hidden = true;
    $('w-drop').hidden = false;
  });
  $('w-html').addEventListener('click', () => {
    if (result) saveBlob(new Blob([result.html], { type: 'text/html;charset=utf-8' }), `${base}.html`);
  });
  $('w-txt').addEventListener('click', () => {
    if (result) saveBlob(new Blob(['\ufeff' + result.text], { type: 'text/plain;charset=utf-8' }), `${base}.txt`);
  });
  const copy = $<HTMLButtonElement>('w-copy');
  copy.addEventListener('click', () =>
    withBusy(copy, '复制中…', async () => {
      if (!result) return;
      await navigator.clipboard.writeText(result.body);
      toast('已复制正文的 HTML 代码');
    }),
  );
}
