/**
 * 把 LibreOffice WebAssembly 引擎和各种文字的字体放进 dist/engine/。
 *
 * - 大文件（soffice.wasm、soffice.data、字体）在构建时预先压缩成 brotli 和 gzip 两份，
 *   放在 dist/engine/files/<名字>.<内容哈希>.br / .gz。文件名带内容哈希：
 *   网站升级时内容没变的文件地址不变，浏览器缓存继续有效，不用重新下载。
 * - 小的 JS 文件、manifest.json 和 coverage.json 放在 dist/engine/<版本>/，由托管方自己 gzip。
 * - 另外打包 Service Worker 用的 brotli 解码器：dist/brotli-dec.js 和 dist/brotli-dec.wasm。
 *
 * 另外写出 coverage.json：引擎自带字体合起来覆盖哪些字符，以及每个额外字体覆盖哪些字符（基本多文种平面的位图）。
 * 浏览器据此判断一份文档缺哪种文字的字体，只下载需要的那一个。
 */
import { mkdirSync, copyFileSync, renameSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { gzip, brotliCompress, constants } from 'node:zlib';
import { promisify } from 'node:util';
import { build } from 'rolldown';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { bmpCoverage, orBits, countBits } from './font-coverage.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve('@matbee/libreoffice-converter/package.json'));
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));

// 额外字体，按优先顺序排列：一个字符多个字体都有时，用排在前面的那个。
// 中日韩字体放在最后，因为它们最大；文档里有假名时优先日文字体、有韩文时优先韩文字体，由浏览器端决定。
const FONTS = [
  ['NotoSansThai-Regular.ttf', 'th'],
  ['NotoSansDevanagari-Regular.ttf', 'hi'],
  ['NotoSansBengali-Regular.ttf', 'bn'],
  ['NotoSansTamil-Regular.ttf', 'ta'],
  ['NotoSansTelugu-Regular.ttf', 'te'],
  ['NotoSansGujarati-Regular.ttf', 'gu'],
  ['NotoSansGurmukhi-Regular.ttf', 'pa'],
  ['NotoSansKannada-Regular.ttf', 'kn'],
  ['NotoSansMalayalam-Regular.ttf', 'ml'],
  ['NotoSansSinhala-Regular.ttf', 'si'],
  ['NotoSansKhmer-Regular.ttf', 'km'],
  ['NotoSansMyanmar-Regular.ttf', 'my'],
  ['NotoSansEthiopic-Regular.ttf', 'am'],
  ['NotoSansSC-Regular.otf', 'zh-Hans'],
  ['NotoSansTC-Regular.otf', 'zh-Hant'],
  ['NotoSansJP-Regular.otf', 'ja'],
  ['NotoSansKR-Regular.otf', 'ko'],
];
const fontPath = (f) => join(root, 'engine/fonts', f);

const engineRoot = join(root, 'dist/engine');
rmSync(engineRoot, { recursive: true, force: true });
const filesDir = join(engineRoot, 'files');
mkdirSync(filesDir, { recursive: true });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// 小文件先放进临时目录，版本号算出来后再改名
const tmp = join(engineRoot, '_tmp');
mkdirSync(tmp);
const plain = [
  ['wasm/soffice.js', 'soffice.js'],
  ['wasm/soffice.worker.js', 'soffice.worker.js'],
  ['dist/browser.worker.global.js', 'browser.worker.js'],
];
for (const [from, to] of plain) copyFileSync(join(pkgDir, from), join(tmp, to));

// 引擎的 WebAssembly 线程池默认只有 4 个线程。转换时线程不够用，新线程要等引擎空下来才能启动，
// 而引擎正在等这个线程，会卡住很久。预先多开几个线程能大大减少这种情况。
{
  const js = join(tmp, 'soffice.js');
  const src = readFileSync(js, 'utf8');
  if (!src.includes('pthreadPoolSize=4')) throw new Error('soffice.js 里找不到线程池大小，引擎版本变了，请检查');
  writeFileSync(js, src.replace('pthreadPoolSize=4', 'pthreadPoolSize=8'));
}

const big = [
  [join(pkgDir, 'wasm/soffice.wasm'), 'soffice.wasm'],
  [join(pkgDir, 'wasm/soffice.data'), 'soffice.data'],
  ...FONTS.map(([f]) => [fontPath(f), f]),
];
const gz = promisify(gzip);
const br = promisify(brotliCompress);
const files = {};
// 各文件并行压缩（brotli 最高压缩率很慢，最大的 soffice.wasm 要几分钟）
await Promise.all(
  big.map(async ([from, name]) => {
    const t = Date.now();
    const raw = readFileSync(from);
    const hash = sha(raw).slice(0, 16);
    const [g, b] = await Promise.all([
      gz(raw, { level: constants.Z_BEST_COMPRESSION }),
      br(raw, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_LGWIN]: 24,
          [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
        },
      }),
    ]);
    writeFileSync(join(filesDir, `${name}.${hash}.gz`), g);
    writeFileSync(join(filesDir, `${name}.${hash}.br`), b);
    files[name] = { raw: raw.length, hash, gz: g.length, gzSha: sha(g), br: b.length, brSha: sha(b) };
    const mb = (n) => (n / 1e6).toFixed(1);
    console.log(`${name}: ${mb(raw.length)} MB -> ${mb(g.length)} MB gzip, ${mb(b.length)} MB brotli (${Date.now() - t} ms)`);
  }),
);

// 版本号由小文件和各大文件的哈希决定，任何一个变了版本就变
const vh = createHash('sha256');
for (const [, to] of plain) vh.update(readFileSync(join(tmp, to)));
for (const [, name] of big) vh.update(`${name}:${files[name].hash}\n`);
const version = `lo-${pkg.version}-${vh.digest('hex').slice(0, 8)}`;
const out = join(engineRoot, version);
renameSync(tmp, out);

// manifest 里的文件按固定顺序排列
const manifest = { version, engine: `@matbee/libreoffice-converter@${pkg.version}`, files: Object.fromEntries(big.map(([, n]) => [n, files[n]])) };

// 引擎自带的字体在 soffice.data 里，soffice.js 记录了每个文件的位置
{
  const js = readFileSync(join(pkgDir, 'wasm/soffice.js'), 'utf8');
  const data = readFileSync(join(pkgDir, 'wasm/soffice.data'));
  const bundled = new Uint8Array(8192);
  // 偏移量可能被压缩成科学计数法，例如 14924e3
  const re = /\{filename:"\/instdir\/share\/fonts\/truetype\/[^"]+\.(?:ttf|otf)",start:([\d.e]+),end:([\d.e]+)\}/g;
  let n = 0;
  for (const m of js.matchAll(re)) {
    orBits(bundled, bmpCoverage(data.subarray(Number(m[1]), Number(m[2]))));
    n++;
  }
  if (n < 10) throw new Error(`只在 soffice.data 里找到 ${n} 个字体，引擎格式可能变了`);
  const b64 = (bits) => Buffer.from(bits).toString('base64');
  const coverage = {
    bundled: b64(bundled),
    fonts: FONTS.map(([file, lang]) => ({ file, lang, bits: b64(bmpCoverage(readFileSync(fontPath(file)))) })),
  };
  writeFileSync(join(out, 'coverage.json'), JSON.stringify(coverage));
  console.log(`coverage: ${n} bundled fonts, ${countBits(bundled)} chars`);
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
// 网站只需要知道当前版本在哪里
writeFileSync(join(engineRoot, 'current.json'), JSON.stringify({ version }));
console.log(`engine ${version} ready`);

// Service Worker 用的 brotli 解码器：打包成普通脚本（Service Worker 用 importScripts 加载）
await build({
  input: join(root, 'scripts/sw/brotli-entry.ts'),
  platform: 'browser',
  logLevel: 'warn',
  output: { file: join(root, 'dist/brotli-dec.js'), format: 'iife', name: 'BrotliDec', minify: true },
});
copyFileSync(require.resolve('brotli-dec-wasm/web/bg.wasm'), join(root, 'dist/brotli-dec.wasm'));
console.log('brotli decoder for the service worker ready');

// 用来检查 GitHub Pages 对不同文件类型是否 gzip 的探测文件（各 64 KB、内容高度可压缩），只在 ?diag 页面里用到
const probeDir = join(root, 'dist/probe');
mkdirSync(probeDir, { recursive: true });
const probe = Buffer.from('doc-convert-web compression probe 0123456789 '.repeat(1500)).subarray(0, 65536);
for (const ext of ['wasm', 'data', 'otf', 'json', 'js', 'gz']) writeFileSync(join(probeDir, `probe.${ext}`), probe);
