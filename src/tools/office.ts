import { $, toast, wireDrop, errMsg } from '../ui';
import { saveBlob, formatSize } from '../lib/download';
import { UserError } from '../converters/errors';
import {
  loadManifest, supportsEngine, ensureIsolation, cachedFiles, cachedFormats, downloadFiles, downloadSize, clearEngineCache,
  fontFiles, dropBrotli, updateWorker, watchBrotliFailure, CORE_FILES, type Manifest,
} from '../engines/EngineManager';
import { preferredFormat } from '../engines/compression';
import { getConverter, convertToPdf, resetEngine, OFFICE_EXT } from '../engines/office';
import { loadCoverage, pickFonts, readDocText, type Coverage } from '../engines/fonts';
import { t, num, locale, type MessageKey } from '../i18n';

const mb = (n: number) => `${num(n / 1024 / 1024, 1)} MB`;

export function init(): void {
  const panel = $('panel-office');
  panel.innerHTML = `
    <h1 class="tool-title">${t('office.title')}</h1>
    <div class="notice" id="o-notice">
      <strong>${t('office.notice')}</strong>
      <span id="o-engine">${t('office.checking')}</span>
    </div>
    <label class="drop" id="o-drop">
      <input type="file" id="o-input" accept=".docx,.doc,.xlsx,.xls,.pptx,.ppt,.odt,.ods,.odp,.rtf" multiple hidden />
      <strong>${t('office.drop')}</strong>
      <span>${t('office.dropHint')}</span>
    </label>
    <div class="progress-box" id="o-progress" hidden>
      <div class="progress"><div></div></div>
      <p class="muted small" id="o-progress-text"></p>
    </div>
    <ul class="results" id="o-results"></ul>
    <div class="actions left">
      <button class="ghost" id="o-clear" hidden>${t('office.clearCache')}</button>
    </div>`;

  const engineText = $('o-engine');
  const progress = $('o-progress');
  const bar = progress.querySelector('.progress > div') as HTMLElement;
  const progressText = $('o-progress-text');
  const results = $<HTMLUListElement>('o-results');
  const clearBtn = $<HTMLButtonElement>('o-clear');
  let manifest: Manifest | null = null;
  let coverage: Coverage | null = null;
  let busy = false;

  /** 字体文件名换成文字的名字，例如“泰文和日文”。 */
  const scriptNames = (files: string[]) => {
    const names = files
      .map((f) => coverage?.fonts.find((x) => x.file === f)?.lang)
      .filter((l): l is string => !!l)
      .map((l) => t(`script.${l}` as MessageKey));
    try {
      return new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names);
    } catch {
      return names.join(t('script.listSep'));
    }
  };

  function setProgress(fraction: number | null, text: string): void {
    progress.hidden = false;
    bar.style.width = fraction === null ? '100%' : `${Math.max(2, Math.min(100, fraction * 100))}%`;
    bar.classList.toggle('indeterminate', fraction === null);
    progressText.textContent = text;
  }

  async function refreshStatus(): Promise<void> {
    const unsupported = supportsEngine();
    if (unsupported) {
      engineText.textContent = t(unsupported);
      $('o-drop').classList.add('busy');
      return;
    }
    try {
      manifest ??= await loadManifest();
      coverage ??= await loadCoverage(manifest).catch((e) => {
        console.warn(e);
        return null;
      });
    } catch (e) {
      engineText.textContent = errMsg(e);
      return;
    }
    const m = manifest;
    const have = await cachedFormats(m);
    const format = await preferredFormat();
    const coreGz = CORE_FILES.reduce((s, n) => s + downloadSize(m, n, format), 0);
    const coreRaw = CORE_FILES.reduce((s, n) => s + m.files[n].raw, 0);
    const fontSizes = fontFiles(m).map((n) => downloadSize(m, n, format));
    const coreReady = CORE_FILES.every((n) => have.has(n));
    if (coreReady) {
      const size = mb([...have].reduce((s, [n, f]) => s + downloadSize(m, n, f), 0));
      const fonts = fontFiles(manifest).filter((n) => have.has(n));
      engineText.textContent = fonts.length && coverage
        ? t('office.cachedFonts', { scripts: scriptNames(fonts), size })
        : t('office.cached', { size });
      clearBtn.hidden = false;
    } else {
      engineText.textContent = t('office.firstUse', {
        size: mb(coreGz),
        raw: mb(coreRaw),
        fontMin: fontSizes.length ? kb(Math.min(...fontSizes)) : '',
        fontMax: fontSizes.length ? mb(Math.max(...fontSizes)) : '',
      });
      clearBtn.hidden = true;
    }
  }

  async function convertFiles(files: File[]): Promise<void> {
    const docs = files.filter((f) => OFFICE_EXT.test(f.name));
    if (docs.length < files.length) toast(t('office.skipped'), true);
    if (!docs.length || busy) return;
    busy = true;
    $('o-drop').classList.add('busy');
    try {
      const unsupported = supportsEngine();
      if (unsupported) throw new UserError(unsupported);
      if (!(await ensureIsolation())) {
        setProgress(null, t('office.isolatingPick'));
        return;
      }
      manifest ??= await loadManifest();
      const m = manifest;
      const inputs = await Promise.all(docs.map(async (f) => ({ file: f, bytes: await f.arrayBuffer() })));
      const perFile = await neededFonts(m, inputs.map((i) => i.bytes));
      const fonts = [...new Set(perFile.flat())];
      await updateWorker();
      const prepare = async () => {
        const have = await cachedFiles(m);
        const coreMissing = CORE_FILES.some((n) => !have.has(n));
        const fontsMissing = fonts.filter((n) => !have.has(n));
        const start = performance.now();
        await downloadFiles(m, [...CORE_FILES, ...fonts], (p) => {
          const secs = (performance.now() - start) / 1000;
          const speed = secs > 1 ? t('office.speed', { rate: mb(p.loaded / secs) }) : '';
          const sizes = { done: mb(p.loaded), total: mb(p.total), speed };
          setProgress(
            p.loaded / p.total,
            coreMissing || !fontsMissing.length
              ? t('office.downloading', sizes)
              : t('office.downloadingFonts', { ...sizes, scripts: scriptNames(fontsMissing) }),
          );
        });
        setProgress(null, t('office.starting'));
        await getConverter(m, perFile[0], (p) => setProgress(p.percent / 100, t('office.startingStep', { step: stepName(p.message) })));
      };
      const watch = watchBrotliFailure();
      try {
        const run = prepare();
        run.catch(() => {});
        await Promise.race([run, watch.failed]);
      } catch (e) {
        // 引擎用 brotli 文件启动失败时（解码器出问题），改用 gzip 版重下一次再试；网络等问题照常报错
        const usedBrotli = [...(await cachedFormats(m)).values()].includes('br');
        if (e instanceof UserError || !usedBrotli) throw e;
        console.warn('engine failed with brotli files, retrying with gzip', e);
        resetEngine();
        await dropBrotli(m);
        await prepare();
      } finally {
        watch.stop();
      }
      await refreshStatus();
      for (const [k, { file, bytes }] of inputs.entries()) {
        const label = t('office.converting', { name: file.name, i: k + 1, n: inputs.length });
        setProgress(k / inputs.length, `${label}…`);
        const li = document.createElement('li');
        try {
          const t0 = performance.now();
          const data = await convertToPdf(
            m,
            perFile[k],
            bytes,
            file.name,
            (p) => setProgress((k + p.percent / 100) / inputs.length, t('office.convertingStep', { label, step: stepName(p.message) })),
            () => setProgress(null, t('office.retry', { label })),
          );
          const name = file.name.replace(/\.[^.]+$/, '') + '.pdf';
          const blob = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = name;
          a.textContent = name;
          li.append(a, document.createTextNode(t('office.resultMeta', { size: formatSize(blob.size), secs: num((performance.now() - t0) / 1000, 1) })));
          if (inputs.length === 1) saveBlob(blob, name);
        } catch (e) {
          li.className = 'err';
          li.textContent = t('office.failed', { name: file.name, msg: e instanceof UserError ? t(e.key, e.params) : e instanceof Error ? e.message : '' });
        }
        results.prepend(li);
      }
      setProgress(1, t('office.done', { n: inputs.length }));
      setTimeout(() => (progress.hidden = true), 4000);
    } catch (e) {
      progress.hidden = true;
      toast(errMsg(e), true);
    } finally {
      busy = false;
      $('o-drop').classList.remove('busy');
    }
  }

  /** 读出每个文档里的文字，挑出各自要的字体。读不出来时不加字体，照常转换。 */
  async function neededFonts(m: Manifest, all: ArrayBuffer[]): Promise<string[][]> {
    try {
      coverage ??= await loadCoverage(m);
    } catch (e) {
      console.warn(e);
      return all.map(() => []);
    }
    const cov = coverage;
    return Promise.all(
      all.map(async (bytes) => {
        try {
          return pickFonts(await readDocText(bytes), cov);
        } catch (e) {
          console.warn(e);
          return [];
        }
      }),
    );
  }

  wireDrop($('o-drop'), $<HTMLInputElement>('o-input'), (files) => void convertFiles(files));
  clearBtn.addEventListener('click', async () => {
    await clearEngineCache();
    toast(t('office.cleared'));
    await refreshStatus();
  });
  void refreshStatus().then(() => {
    // 打开这个标签页时就启用跨源隔离（注册 Service Worker 并刷新一次），
    // 这样用户第一次选的文件不会因为刷新而丢掉
    if (!supportsEngine() && !window.crossOriginIsolated) {
      engineText.textContent = t('office.isolating');
      ensureIsolation().catch((e) => {
        engineText.textContent = errMsg(e);
      });
    }
  });
}

const kb = (n: number) => `${num(Math.max(1, Math.round(n / 1024)))} KB`;

/** 引擎的英文进度提示换成界面语言 */
function stepName(msg: string): string {
  const key: MessageKey = /writing input/i.test(msg)
    ? 'office.step.read'
    : /loading document/i.test(msg)
      ? 'office.step.open'
      : /convert/i.test(msg)
        ? 'office.step.layout'
        : /saving/i.test(msg)
          ? 'office.step.pdf'
          : /reading output/i.test(msg)
            ? 'office.step.output'
            : /done|complete|ready/i.test(msg)
              ? 'office.step.done'
              : 'office.step.working';
  return t(key);
}
