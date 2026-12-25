import { $, toast, wireDrop, withBusy, errMsg } from '../ui';
import { t } from '../i18n';
import { saveBlob, formatSize } from '../lib/download';
import { runInWorker } from '../workers/client';
import type { WordResult } from '../converters/word';

export function init(): void {
  const panel = $('panel-word');
  panel.innerHTML = `
    <h1 class="tool-title">${t('word.title')}</h1>
    <label class="drop" id="w-drop">
      <input type="file" id="w-input" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden />
      <strong>${t('word.drop')}</strong>
      <span>${t('word.dropHint')}</span>
    </label>
    <div id="w-body" hidden>
      <div class="split-file"><span id="w-name"></span><button class="ghost" id="w-reset">${t('common.changeFile')}</button></div>
      <div class="actions left">
        <button class="primary" id="w-html">${t('word.downloadHtml')}</button>
        <button class="ghost" id="w-txt">${t('word.downloadText')}</button>
        <button class="ghost" id="w-copy">${t('word.copyHtml')}</button>
      </div>
      <p id="w-warn" class="muted small" hidden></p>
      <iframe id="w-preview" class="doc-preview" title="${t('word.previewTitle')}" sandbox></iframe>
    </div>`;

  let result: WordResult | null = null;
  let base = 'document';

  async function load(files: File[]): Promise<void> {
    const f = files.find((x) => /\.docx$/i.test(x.name));
    if (!f) {
      if (files.some((x) => /\.doc$/i.test(x.name))) toast(t('word.docUnsupported'), true);
      else if (files.length) toast(t('word.chooseDocx'), true);
      return;
    }
    const drop = $('w-drop');
    drop.classList.add('busy');
    try {
      base = f.name.replace(/\.docx$/i, '') || 'document';
      result = await runInWorker('docxToHtml', [await f.arrayBuffer(), base]);
    } catch (e) {
      toast(errMsg(e), true);
      return;
    } finally {
      drop.classList.remove('busy');
    }
    $('w-name').textContent = `${f.name} · ${formatSize(f.size)}`;
    $<HTMLIFrameElement>('w-preview').srcdoc = result.html;
    const warn = $('w-warn');
    warn.hidden = result.warnings.length === 0;
    warn.textContent = result.warnings.length
      ? t('word.warnings', { n: result.warnings.length })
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
    withBusy(copy, t('word.copying'), async () => {
      if (!result) return;
      await navigator.clipboard.writeText(result.body);
      toast(t('word.copied'));
    }),
  );
}
