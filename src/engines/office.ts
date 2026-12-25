/**
 * LibreOffice WebAssembly 转换器的封装。引擎在它自己的 Web Worker 里运行（库自带），
 * 这里负责按需加载库、装上文档需要的字体、需要时重新初始化。
 */
import { engineBase, readCachedFile, type Manifest } from './EngineManager';

type Lib = typeof import('@matbee/libreoffice-converter/browser');
type Converter = InstanceType<Lib['WorkerBrowserConverter']>;

let current: { conv: Converter; fonts: Set<string>; version: string } | null = null;
let starting: Promise<Converter> | null = null;
/** 每次停掉引擎加一，正在启动的旧引擎据此知道自己已经作废 */
let generation = 0;
/** 引擎的进度回调在创建时就定了，这里换成可变的，启动和转换时各自显示自己的进度 */
let progressHandler: (p: StartProgress) => void = () => {};

export interface StartProgress {
  percent: number;
  message: string;
}

/**
 * 中日韩字体共用汉字，引擎里同时装着两种时，汉字可能用错写法（比如日文文档用了韩文字形），
 * 所以中日韩字体只装当前文档要的那种；其他文字的字体互不冲突，装上了就一直留着。
 */
const CJK_FONT = /NotoSans(SC|TC|JP|KR)-/;

const ready = (m: Manifest, fonts: string[]) =>
  !!current &&
  current.version === m.version &&
  fonts.every((f) => current!.fonts.has(f)) &&
  [...current.fonts].every((f) => !CJK_FONT.test(f) || fonts.includes(f));

/** 拿到装好了这些字体的引擎。已经在运行的引擎缺字体时，带上原有的和新的字体重新启动。 */
export async function getConverter(m: Manifest, fonts: string[], onProgress: (p: StartProgress) => void): Promise<Converter> {
  progressHandler = onProgress;
  if (ready(m, fonts)) return current!.conv;
  if (starting) await starting.catch(() => {});
  if (ready(m, fonts)) return current!.conv;
  const gen = generation;
  starting = (async () => {
    const all = new Set(fonts);
    if (current) {
      // 引擎只能在启动时装字体，所以要重启；引擎文件已在缓存里，比第一次快很多
      if (current.version === m.version) current.fonts.forEach((f) => !CJK_FONT.test(f) && all.add(f));
      // 直接结束旧的 Worker：库的 destroy() 只是让引擎退出，同一页面里再启动新引擎会崩溃（WebAssembly unreachable）
      kill();
    }
    const lib = await import('@matbee/libreoffice-converter/browser');
    const base = engineBase(m.version);
    const fontData = await Promise.all([...all].map(async (f) => ({ filename: f, data: await readCachedFile(m, f) })));
    const conv = new lib.WorkerBrowserConverter({
      ...lib.createWasmPaths(base),
      browserWorkerJs: base + 'browser.worker.js',
      fonts: fontData,
      onProgress: (p) => progressHandler({ percent: p.percent, message: p.message }),
    });
    await conv.initialize();
    if (gen !== generation) {
      void conv.destroy().catch(() => {});
      throw new Error('engine reset during start');
    }
    current = { conv, fonts: all, version: m.version };
    return conv;
  })();
  const mine = starting;
  try {
    return await mine;
  } finally {
    if (starting === mine) starting = null;
  }
}

/** 停掉引擎，下次用时重新启动。 */
export function resetEngine(): void {
  generation++;
  starting = null;
  kill();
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
  fonts: string[],
  bytes: ArrayBuffer,
  name: string,
  onProgress: (p: StartProgress) => void,
  onRetry: () => void,
): Promise<Uint8Array> {
  const limit = 20_000 + (bytes.byteLength / 1048576) * 20_000;
  for (let attempt = 0; ; attempt++) {
    const conv = await getConverter(m, fonts, onProgress);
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

export const OFFICE_EXT = /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i;
