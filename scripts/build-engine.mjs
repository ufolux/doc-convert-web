/**
 * 把 LibreOffice WebAssembly 引擎和各种文字的字体放进 dist/engine/<版本>/。
 *
 * 大文件在构建时预先压缩成 .gz（不依赖托管方是否压缩），浏览器下载 .gz 后用原生 DecompressionStream 解压。
 * 小的 JS 文件原样放置，由托管方自己 gzip。
 *
 * 另外写出 coverage.json：引擎自带字体合起来覆盖哪些字符，以及每个额外字体覆盖哪些字符（基本多文种平面的位图）。
 * 浏览器据此判断一份文档缺哪种文字的字体，只下载需要的那一个。
 */
import { createReadStream, createWriteStream, mkdirSync, copyFileSync, statSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createGzip, constants } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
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

// 版本号由引擎版本和字体内容决定，换版本时浏览器会重新下载，旧缓存会被清掉
const fontHash = FONTS.reduce((h, [f]) => h.update(readFileSync(fontPath(f))), createHash('sha256')).digest('hex').slice(0, 8);
const version = `lo-${pkg.version}-${fontHash}`;
const out = join(root, 'dist/engine', version);
rmSync(join(root, 'dist/engine'), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const plain = [
  ['wasm/soffice.js', 'soffice.js'],
  ['wasm/soffice.worker.js', 'soffice.worker.js'],
  ['dist/browser.worker.global.js', 'browser.worker.js'],
];
for (const [from, to] of plain) copyFileSync(join(pkgDir, from), join(out, to));

// 引擎的 WebAssembly 线程池默认只有 4 个线程。转换时线程不够用，新线程要等引擎空下来才能启动，
// 而引擎正在等这个线程，会卡住很久。预先多开几个线程能大大减少这种情况。
{
  const js = join(out, 'soffice.js');
  const src = readFileSync(js, 'utf8');
  if (!src.includes('pthreadPoolSize=4')) throw new Error('soffice.js 里找不到线程池大小，引擎版本变了，请检查');
  writeFileSync(js, src.replace('pthreadPoolSize=4', 'pthreadPoolSize=8'));
}

const big = [
  [join(pkgDir, 'wasm/soffice.wasm'), 'soffice.wasm'],
  [join(pkgDir, 'wasm/soffice.data'), 'soffice.data'],
  ...FONTS.map(([f]) => [fontPath(f), f]),
];
const files = {};
for (const [from, name] of big) {
  const t = Date.now();
  await pipeline(createReadStream(from), createGzip({ level: constants.Z_BEST_COMPRESSION }), createWriteStream(join(out, name + '.gz')));
  files[name] = { raw: statSync(from).size, gz: statSync(join(out, name + '.gz')).size };
  console.log(`${name}: ${(files[name].raw / 1e6).toFixed(1)} MB -> ${(files[name].gz / 1e6).toFixed(1)} MB gzip (${Date.now() - t} ms)`);
}

const manifest = { version, engine: `@matbee/libreoffice-converter@${pkg.version}`, files };

// 引擎自带的字体在 soffice.data 里，soffice.js 记录了每个文件的位置
{
  const js = readFileSync(join(pkgDir, 'wasm/soffice.js'), 'utf8');
  const data = readFileSync(join(pkgDir, 'wasm/soffice.data'));
  const bundled = new Uint8Array(8192);
  const re = /\{filename:"\/instdir\/share\/fonts\/truetype\/[^"]+\.(?:ttf|otf)",start:(\d+),end:(\d+)\}/g;
  let n = 0;
  for (const m of js.matchAll(re)) {
    orBits(bundled, bmpCoverage(data.subarray(+m[1], +m[2])));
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
writeFileSync(join(root, 'dist/engine/current.json'), JSON.stringify({ version }));
console.log(`engine ${version} ready`);

// 用来检查 GitHub Pages 对不同文件类型是否 gzip 的探测文件（各 64 KB、内容高度可压缩），只在 ?diag 页面里用到
const probeDir = join(root, 'dist/probe');
mkdirSync(probeDir, { recursive: true });
const probe = Buffer.from('doc-convert-web compression probe 0123456789 '.repeat(1500)).subarray(0, 65536);
for (const ext of ['wasm', 'data', 'otf', 'json', 'js', 'gz']) writeFileSync(join(probeDir, `probe.${ext}`), probe);
