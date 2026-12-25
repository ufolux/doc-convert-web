import { $, toast, wireDrop, errMsg } from '../ui';
import { saveBlob, formatSize } from '../lib/download';
import { UserError } from '../converters/errors';
import {
  loadManifest, supportsEngine, ensureIsolation, cachedFiles, downloadFiles, clearEngineCache,
  CORE_FILES, FONT_FILE, type Manifest,
} from '../engines/EngineManager';
import { getConverter, convertToPdf, hasCjk, OFFICE_EXT } from '../engines/office';

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export function init(): void {
  const panel = $('panel-office');
  panel.innerHTML = `
    <h1 class="tool-title">Office 转 PDF</h1>
    <div class="notice" id="o-notice">
      <strong>使用 LibreOffice 引擎在浏览器里转换，文件不会上传。</strong>
      <span id="o-engine">正在检查转换引擎…</span>
    </div>
    <label class="drop" id="o-drop">
      <input type="file" id="o-input" accept=".docx,.doc,.xlsx,.xls,.pptx,.ppt,.odt,.ods,.odp,.rtf" multiple hidden />
      <strong>拖入 Word、Excel 或 PowerPoint 文件，或点击选择</strong>
      <span>支持 .docx .doc .xlsx .xls .pptx .ppt .odt .ods .odp .rtf，可以一次选多个</span>
    </label>
    <div class="progress-box" id="o-progress" hidden>
      <div class="progress"><div></div></div>
      <p class="muted small" id="o-progress-text"></p>
    </div>
    <ul class="results" id="o-results"></ul>
    <div class="actions left">
      <button class="ghost" id="o-clear" hidden>删除本地缓存的引擎</button>
    </div>`;

  const engineText = $('o-engine');
  const progress = $('o-progress');
  const bar = progress.querySelector('.progress > div') as HTMLElement;
  const progressText = $('o-progress-text');
  const results = $<HTMLUListElement>('o-results');
  const clearBtn = $<HTMLButtonElement>('o-clear');
  let manifest: Manifest | null = null;
  let busy = false;

  function setProgress(fraction: number | null, text: string): void {
    progress.hidden = false;
    bar.style.width = fraction === null ? '100%' : `${Math.max(2, Math.min(100, fraction * 100))}%`;
    bar.classList.toggle('indeterminate', fraction === null);
    progressText.textContent = text;
  }

  async function refreshStatus(): Promise<void> {
    const unsupported = supportsEngine();
    if (unsupported) {
      engineText.textContent = unsupported;
      $('o-drop').classList.add('busy');
      return;
    }
    try {
      manifest ??= await loadManifest();
    } catch (e) {
      engineText.textContent = errMsg(e);
      return;
    }
    const have = await cachedFiles(manifest);
    const coreGz = CORE_FILES.reduce((s, n) => s + manifest!.files[n].gz, 0);
    const coreRaw = CORE_FILES.reduce((s, n) => s + manifest!.files[n].raw, 0);
    const font = manifest.files[FONT_FILE];
    const coreReady = CORE_FILES.every((n) => have.has(n));
    if (coreReady) {
      const size = [...have].reduce((s, n) => s + manifest!.files[n].gz, 0);
      engineText.textContent = `转换引擎已缓存在本机（${mb(size)}${have.has(FONT_FILE) ? '，含中文字体' : ''}），不用再下载。`;
      clearBtn.hidden = false;
    } else {
      engineText.textContent = `第一次使用需要下载转换引擎 ${mb(coreGz)}（解压后 ${mb(coreRaw)}），文档里有中文时再加 ${mb(font.gz)} 字体。只下载一次，之后从本机缓存读取。`;
      clearBtn.hidden = true;
    }
  }

  async function convertFiles(files: File[]): Promise<void> {
    const docs = files.filter((f) => OFFICE_EXT.test(f.name));
    if (docs.length < files.length) toast('已忽略不支持的文件', true);
    if (!docs.length || busy) return;
    busy = true;
    $('o-drop').classList.add('busy');
    try {
      const unsupported = supportsEngine();
      if (unsupported) throw new UserError(unsupported);
      if (!(await ensureIsolation())) {
        setProgress(null, '正在启用转换环境，页面会自动刷新一次，刷新后请重新选择文件…');
        return;
      }
      manifest ??= await loadManifest();
      const m = manifest;
      const inputs = await Promise.all(docs.map(async (f) => ({ file: f, bytes: await f.arrayBuffer() })));
      const needCjk = (await Promise.all(inputs.map((i) => hasCjk(i.bytes)))).some(Boolean);
      const names = needCjk ? [...CORE_FILES, FONT_FILE] : CORE_FILES;
      const start = performance.now();
      await downloadFiles(m, names, (p) => {
        const secs = (performance.now() - start) / 1000;
        const speed = secs > 1 ? `，${mb(p.loaded / secs)}/秒` : '';
        setProgress(p.loaded / p.total, `正在下载转换引擎：${mb(p.loaded)} / ${mb(p.total)}${speed}`);
      });
      setProgress(null, '正在启动转换引擎，第一次启动可能要几十秒…');
      await getConverter(m, needCjk, (p) => setProgress(p.percent / 100, `正在启动转换引擎：${p.message}`));
      await refreshStatus();
      for (const [k, { file, bytes }] of inputs.entries()) {
        const label = `正在转换 ${file.name}（${k + 1}/${inputs.length}）`;
        setProgress(k / inputs.length, `${label}…`);
        const li = document.createElement('li');
        try {
          const t = performance.now();
          const data = await convertToPdf(
            m,
            needCjk,
            bytes,
            file.name,
            (p) => setProgress((k + p.percent / 100) / inputs.length, `${label}：${stepName(p.message)}`),
            () => setProgress(null, `${label}：引擎没有响应，正在重启后重试…`),
          );
          const name = file.name.replace(/\.[^.]+$/, '') + '.pdf';
          const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = name;
          a.textContent = name;
          li.append(a, document.createTextNode(` · ${formatSize(blob.size)} · ${((performance.now() - t) / 1000).toFixed(1)} 秒`));
          if (inputs.length === 1) saveBlob(blob, name);
        } catch (e) {
          li.className = 'err';
          li.textContent = `${file.name}：转换失败。${e instanceof Error ? e.message : ''}`;
        }
        results.prepend(li);
      }
      setProgress(1, `完成，共转换 ${inputs.length} 个文件${inputs.length > 1 ? '，点下面的文件名下载' : ''}`);
      setTimeout(() => (progress.hidden = true), 4000);
    } catch (e) {
      progress.hidden = true;
      toast(errMsg(e), true);
    } finally {
      busy = false;
      $('o-drop').classList.remove('busy');
    }
  }

  wireDrop($('o-drop'), $<HTMLInputElement>('o-input'), (files) => void convertFiles(files));
  clearBtn.addEventListener('click', async () => {
    await clearEngineCache();
    toast('已删除本地缓存的转换引擎，下次使用时会重新下载');
    await refreshStatus();
  });
  void refreshStatus().then(() => {
    // 打开这个标签页时就启用跨源隔离（注册 Service Worker 并刷新一次），
    // 这样用户第一次选的文件不会因为刷新而丢掉
    if (!supportsEngine() && !window.crossOriginIsolated) {
      engineText.textContent = '正在启用转换环境，页面会自动刷新一次…';
      ensureIsolation().catch((e) => {
        engineText.textContent = errMsg(e);
      });
    }
  });
}

/** 引擎的英文进度提示换成中文 */
function stepName(msg: string): string {
  if (/writing input/i.test(msg)) return '读入文件';
  if (/loading document/i.test(msg)) return '打开文档';
  if (/convert/i.test(msg)) return '排版';
  if (/saving/i.test(msg)) return '生成 PDF';
  if (/reading output/i.test(msg)) return '读取结果';
  if (/done|complete/i.test(msg)) return '完成';
  return '处理中';
}
