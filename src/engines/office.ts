/**
 * LibreOffice WebAssembly 转换器的封装。引擎在它自己的 Web Worker 里运行（库自带），
 * 这里负责按需加载库、装上中文字体、需要时重新初始化。
 */
import { engineBase, readCachedFile, FONT_FILE, type Manifest } from './EngineManager';

type Lib = typeof import('@matbee/libreoffice-converter/browser');
type Converter = InstanceType<Lib['WorkerBrowserConverter']>;

let current: { conv: Converter; withCjk: boolean; version: string } | null = null;
let starting: Promise<Converter> | null = null;
/** 引擎的进度回调在创建时就定了，这里换成可变的，启动和转换时各自显示自己的进度 */
let progressHandler: (p: StartProgress) => void = () => {};

export interface StartProgress {
  percent: number;
  message: string;
}

export async function getConverter(m: Manifest, withCjk: boolean, onProgress: (p: StartProgress) => void): Promise<Converter> {
  progressHandler = onProgress;
  if (current && current.version === m.version && (current.withCjk || !withCjk)) return current.conv;
  if (starting) await starting.catch(() => {});
  if (current && current.version === m.version && (current.withCjk || !withCjk)) return current.conv;
  starting = (async () => {
    if (current) {
      // 需要加中文字体时只能重新初始化，引擎文件已在缓存里，比第一次快很多
      await current.conv.destroy().catch(() => {});
      current = null;
    }
    const lib = await import('@matbee/libreoffice-converter/browser');
    const base = engineBase(m.version);
    const fonts = withCjk ? [{ filename: FONT_FILE, data: await readCachedFile(m, FONT_FILE) }] : [];
    const conv = new lib.WorkerBrowserConverter({
      ...lib.createWasmPaths(base),
      browserWorkerJs: base + 'browser.worker.js',
      fonts,
      onProgress: (p) => progressHandler({ percent: p.percent, message: p.message }),
    });
    await conv.initialize();
    current = { conv, withCjk, version: m.version };
    return conv;
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

/** 立刻停掉引擎：库的 destroy 会先给 Worker 发消息，Worker 卡住时这条消息永远没有回音 */
function kill(): void {
  const c = current?.conv as unknown as { worker?: Worker | null } | undefined;
  c?.worker?.terminate();
  if (c) c.worker = null;
  void current?.conv.destroy().catch(() => {});
  current = null;
}

export class EngineStuck extends Error {}

/**
 * 转换一个文件。引擎偶尔会在多线程里卡住（WebAssembly 线程池的已知问题），
 * 卡住时不会报错，只会等很久。这里给每个文件一个看门狗：超时就重启引擎再试一次。
 */
export async function convertToPdf(
  m: Manifest,
  withCjk: boolean,
  bytes: ArrayBuffer,
  name: string,
  onProgress: (p: StartProgress) => void,
  onRetry: () => void,
): Promise<Uint8Array> {
  const limit = 20_000 + (bytes.byteLength / 1048576) * 20_000;
  for (let attempt = 0; ; attempt++) {
    const conv = await getConverter(m, withCjk, onProgress);
    let timer = 0;
    const job = conv.convert(new Uint8Array(bytes.slice(0)), { outputFormat: 'pdf' }, name);
    try {
      if (attempt > 0) return (await job).data as Uint8Array;
      const stuck = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new EngineStuck()), limit);
      });
      return ((await Promise.race([job, stuck])).data as Uint8Array);
    } catch (e) {
      if (!(e instanceof EngineStuck)) throw e;
      job.catch(() => {});
      kill();
      onRetry();
    } finally {
      clearTimeout(timer);
    }
  }
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;

/**
 * 判断文档里有没有中日韩文字，决定要不要下载中文字体。
 * .docx / .pptx / .xlsx / .odt 等是 zip，读里面的 XML；拿不准时返回 true。
 */
export async function hasCjk(bytes: ArrayBuffer): Promise<boolean> {
  const u8 = new Uint8Array(bytes);
  if (u8[0] === 0x50 && u8[1] === 0x4b) {
    try {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(bytes);
      const names = Object.keys(zip.files).filter(
        (n) => /\.xml$/i.test(n) && !/^(\[Content_Types\]|_rels\/|docProps\/)|(fontTable|styles|theme\d*|settings|fonts)\.xml$/i.test(n),
      );
      for (const n of names) {
        // 只看正文文字，不看标签和属性（中文版 Office 会在属性里写“宋体”之类的字体名）
        const text = (await zip.file(n)!.async('string')).replace(/<[^>]*>/g, '');
        if (CJK.test(text)) return true;
      }
      return false;
    } catch {
      return true;
    }
  }
  // RTF 用 \uNNNN 转义中文（十进制，可能为负数）
  const head = new TextDecoder('latin1').decode(u8.subarray(0, 6));
  if (head.startsWith('{\\rtf')) return /\\u(-?\d{5}|1[2-9]\d{3})/.test(new TextDecoder('latin1').decode(u8));
  // 旧版二进制格式（.doc .xls .ppt）不好可靠判断，稳妥起见加载中文字体
  return true;
}

export const OFFICE_EXT = /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i;
