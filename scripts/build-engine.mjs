/**
 * 把 LibreOffice WebAssembly 引擎和中文字体放进 dist/engine/<版本>/。
 *
 * GitHub Pages 不会对 .wasm、.data 和字体做 gzip 压缩，所以这几个大文件在构建时预先压缩成 .gz，
 * 浏览器下载 .gz 后由 Service Worker 用原生 DecompressionStream 解压。小的 JS 文件原样放置，
 * 由 GitHub Pages 自己 gzip。
 */
import { createReadStream, createWriteStream, mkdirSync, copyFileSync, statSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createGzip, constants } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve('@matbee/libreoffice-converter/package.json'));
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const fontFile = join(root, 'engine/fonts/NotoSansSC-Regular.otf');

// 版本号由引擎版本和字体内容决定，换版本时浏览器会重新下载，旧缓存会被清掉
const fontHash = createHash('sha256').update(readFileSync(fontFile)).digest('hex').slice(0, 8);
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
  [fontFile, 'NotoSansSC-Regular.otf'],
];
const files = {};
for (const [from, name] of big) {
  const t = Date.now();
  await pipeline(createReadStream(from), createGzip({ level: constants.Z_BEST_COMPRESSION }), createWriteStream(join(out, name + '.gz')));
  files[name] = { raw: statSync(from).size, gz: statSync(join(out, name + '.gz')).size };
  console.log(`${name}: ${(files[name].raw / 1e6).toFixed(1)} MB -> ${(files[name].gz / 1e6).toFixed(1)} MB gzip (${Date.now() - t} ms)`);
}

const manifest = { version, engine: `@matbee/libreoffice-converter@${pkg.version}`, files };
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
// 网站只需要知道当前版本在哪里
writeFileSync(join(root, 'dist/engine/current.json'), JSON.stringify({ version }));
console.log(`engine ${version} ready`);

// 用来检查 GitHub Pages 对不同文件类型是否 gzip 的探测文件（各 64 KB、内容高度可压缩），只在 ?diag 页面里用到
const probeDir = join(root, 'dist/probe');
mkdirSync(probeDir, { recursive: true });
const probe = Buffer.from('doc-convert-web compression probe 0123456789 '.repeat(1500)).subarray(0, 65536);
for (const ext of ['wasm', 'data', 'otf', 'json', 'js', 'gz']) writeFileSync(join(probeDir, `probe.${ext}`), probe);
