# doc-convert-web

纯前端的文档转换工具箱。所有处理都在浏览器里完成，文件不会上传到任何服务器。

界面支持 12 种语言：English、简体中文、繁體中文、Español、Français、Deutsch、Português (Brasil)、Русский、日本語、한국어、العربية（从右往左排版）、हिन्दी。默认跟随浏览器语言，可在页面右上角切换，选择会记住；也可以在地址后加 `?lang=ja` 之类直接指定。

## 功能

| 工具 | 说明 |
| --- | --- |
| 合并 PDF | 多个 PDF 拖入，缩略图预览，拖动或按钮排序，合并下载 |
| 拆分 PDF | 按页码范围（如 `1-3, 5, 8-`）、每页一份、每 N 页一份；可把选中的页合成一个文件；多份输出打包 ZIP |
| 整理页面 | 单页或全部旋转、删除页面、拖动排序、倒序，保存为新 PDF |
| PDF 转图片 | 导出 PNG 或 JPG，72 / 150 / 300 DPI，可指定页码范围，多页打包 ZIP |
| 图片转 PDF | JPG、PNG、WebP、GIF、BMP；A4、Letter、A5 或原图尺寸；可选方向和页边距；带 EXIF 旋转的照片会自动转正；JPG、PNG 原样嵌入不重新压缩 |
| Word 转 HTML | .docx 转为带样式的 HTML（保留标题、列表、表格、粗斜体和图片），可预览、下载 HTML 或纯文本、复制正文代码 |
| Office 转 PDF | Word（.docx/.doc）、PowerPoint（.pptx/.ppt）、Excel（.xlsx/.xls）、OpenDocument 和 RTF 转 PDF，用浏览器里的 LibreOffice 排版，保留页眉页脚、页码、编号、表格、图片和图表；可一次选多个文件 |
| Excel ⇄ CSV | .xlsx 转 CSV/TSV（可选工作表或全部打包，默认加 BOM 方便 Excel 打开中文）；CSV 转 .xlsx（自动识别分隔符和编码：UTF-8、UTF-16、GBK、Big5、Shift_JIS、EUC-KR 以及西欧、中欧、俄文、希腊文、土耳其文、希伯来文、阿拉伯文、泰文的 Windows 编码，多个 CSV 合成一个工作簿，数字识别时保留 007、身份证号这类文本） |

页码范围语法：逗号分隔，每段一个文件；`8-` 表示第 8 页到最后，`-3` 表示前 3 页，`5-3` 按倒序；中文逗号、顿号、分号、空格也可以作分隔符。

暂不支持：设置了打开密码的 PDF；Word 转 HTML 和 Excel ⇄ CSV 不支持旧版 .doc、.xls（Office 转 PDF 支持）。

## 架构

按“三级按需加载”的思路组织，越重的部分越晚下载：

1. **基础应用**：页面框架、标签页、拖放和下载工具，加上当前语言的文案。首屏 HTML、脚本、样式和一种语言的文案 gzip 后合计约 16 KB（每种语言的文案是单独的文件，约 5 KB，只下载用到的那种，HTML 里会提前预加载）。
2. **轻量转换引擎**：每个工具是独立的 chunk，第一次打开对应标签页时才下载。pdf-lib、mammoth、read/write-excel-file 都在后台 Web Worker 里按需导入和运行，处理大文件时页面不会卡住。pdf.js 用它自带的 Worker 渲染缩略图和导出图片（需要画布，所以图片编码在主线程）。
3. **重量级 WASM 引擎**：Office 转 PDF 用的 LibreOffice WebAssembly（[@matbee/libreoffice-converter](https://www.npmjs.com/package/@matbee/libreoffice-converter)，MPL-2.0）。只有在“Office 转 PDF”里选了文件才会下载，其他工具完全不受影响。

### Office 转 PDF 的加载方式

| 文件 | 原始大小 | 实际下载（brotli） | 备用（gzip） |
| --- | --- | --- | --- |
| soffice.wasm | 147.4 MB | 33.0 MB | 49.7 MB |
| soffice.data（LibreOffice 的资源文件） | 99.7 MB | 16.1 MB | 28.7 MB |
| 简体中文字体 NotoSansSC | 8.3 MB | 6.0 MB | 7.2 MB |
| 繁体中文字体 NotoSansTC | 5.7 MB | 4.2 MB | 4.9 MB |
| 日文字体 NotoSansJP | 4.5 MB | 3.4 MB | 3.9 MB |
| 韩文字体 NotoSansKR | 4.6 MB | 3.2 MB | 3.8 MB |
| 泰文、孟加拉文、泰米尔文、泰卢固文、古吉拉特文、古木基文、卡纳达文、马拉雅拉姆文、僧伽罗文、高棉文、缅甸文、埃塞俄比亚文字体 | 每种 0.04–0.4 MB | 每种 17–107 KB | 每种 19–160 KB |
| soffice.js 等脚本 | 约 0.5 MB | 由托管方压缩 | |

- **构建时预压缩**：`scripts/build-engine.mjs` 把每个大文件压成 brotli（`.br`）和 gzip（`.gz`）两份，放在 `dist/engine/files/<名字>.<内容哈希>.br|gz`；小脚本、`manifest.json`（各文件的大小、内容哈希和压缩文件的 SHA-256）和 `coverage.json` 放在 `dist/engine/<版本>/`。GitHub Pages 对 `.wasm`、`.data`、字体不一定会压缩，所以不依赖它。brotli 用最高压缩率，构建要多花约 8 分钟。
- **选压缩格式**：浏览器自带 brotli 解压（Safari 18.4+、Firefox 147+）就下 `.br`；Chrome、Edge 目前不带，加载一个约 100 KB 的 WebAssembly 解码器（[brotli-dec-wasm](https://www.npmjs.com/package/brotli-dec-wasm)，MIT/Apache-2.0），先解一小段已知数据自检。解码器加载失败或自检不过就下 `.gz`。
- **浏览器里解压**：`public/sw.js` 是自己的 Service Worker，引擎请求 `soffice.wasm` 时按 `manifest.json` 从 Cache Storage 取对应的压缩文件，边读边解压。Service Worker 里的解码器由构建脚本另外打包成 `dist/brotli-dec.js` 和 `dist/brotli-dec.wasm`。
- **出错回退**：下载的每个文件都校验 SHA-256。Service Worker 解不了 brotli 时会通知页面，页面立刻停下这次启动，删掉 `.br` 缓存，改下 `.gz` 重试，以后在这个浏览器里只用 gzip。
- **只下载变了的文件**：所有引擎文件放在同一个缓存里，以带内容哈希的地址为键。网站升级后内容没变的文件地址不变，直接用缓存；用不到的旧文件自动删掉。旧版网站按版本分的缓存里的 `.gz`，内容和现在一样的（校验 SHA-256）会搬过来，不用重下。页面上有“删除本机引擎缓存”按钮。
- **跨源隔离**：引擎是多线程 WASM，需要 `SharedArrayBuffer`，页面必须是 `crossOriginIsolated`。GitHub Pages 不能加响应头，所以同一个 Service Worker 给页面加上 COOP、COEP 和 CORP 头。它只在第一次使用 Office 转 PDF 时注册，注册后页面自动刷新一次。
- **按文档下载字体**：引擎自带拉丁、希腊、西里尔、阿拉伯、希伯来、天城文（印地语）等字体。别的文字先读文档里的字（docx、pptx、xlsx、odt 是 zip，只看正文，不看字体名；rtf 读 `\u` 转义；旧版 doc、xls、ppt 读 OLE 容器里放正文的流），对照构建时生成的 `coverage.json`（引擎自带字体和每个额外字体各覆盖哪些字符），只下载能补上缺字的那几种。汉字按文档的语言标注、假名、韩文字母和繁体字形选简体、繁体、日文或韩文字体，同一时间只装一种中日韩字体，避免汉字用错写法。字体都是 Noto（SIL OFL 1.1，许可证在 `engine/fonts/`）。
- **防卡死**：引擎偶尔会在线程里卡住。构建时把引擎的线程池从 4 个加到 8 个，转换时每个文件有超时，超时就重启引擎重试一次。
- **诊断**：地址后加 `?diag`（例如 `/doc-convert-web/?diag`）会在页面底部列出每个文件的实际传输大小和是否被压缩，用于检查托管方的 gzip 设置。

| 用途 | 库 |
| --- | --- |
| 合并、拆分、整理页面、图片转 PDF | [pdf-lib](https://pdf-lib.js.org/) |
| 缩略图、PDF 转图片 | [pdf.js](https://mozilla.github.io/pdf.js/)（`pdfjs-dist`） |
| Word 转 HTML | [mammoth.js](https://github.com/mwilliamson/mammoth.js) |
| 读写 .xlsx | [read-excel-file](https://gitlab.com/catamphetamine/read-excel-file)、[write-excel-file](https://gitlab.com/catamphetamine/write-excel-file) |
| 打包 ZIP | [JSZip](https://stuk.github.io/jszip/) |
| 构建 | [Vite](https://vite.dev/) + TypeScript，未使用前端框架 |

目录结构：

```
index.html                 页面框架和标签页
src/main.ts                先加载语言包，再按标签页懒加载各个工具
src/i18n/                  多语言：选语言、复数、填页面文字；locales/ 下每种语言一个文件，en.ts 是键的来源
src/tabs.ts                标签页切换，同步到地址栏 #hash（例如 #word）
src/ui.ts                  通用界面工具：拖放、提示、拖动排序
src/tools/                 每个工具的界面（merge、split、organize、pdf2img、img2pdf、word、sheets、office）
src/engines/               LibreOffice 引擎：下载、缓存、跨源隔离和转换封装
public/sw.js               Service Worker：加跨源隔离头、解压引擎文件
engine/fonts/              按需下载的字体和许可证
scripts/font-coverage.mjs  读字体的 cmap，生成字符覆盖表
scripts/build-engine.mjs   构建时复制并预压缩引擎文件
src/converters/            纯转换逻辑，不依赖 DOM，可在 Worker 和 Node 里运行
src/workers/               转换 Worker、操作注册表和主线程调用接口
src/lib/                   主线程用的 pdf.js 渲染和下载工具
tests/                     转换逻辑单元测试和界面测试（Vitest + happy-dom）
scripts/                   用真实 PDF 做端到端检查的脚本
```

新增一种界面语言：复制 `src/i18n/locales/en.ts` 改成新语言（TypeScript 会检查键是否齐全，`tests/i18n.test.ts` 会检查参数和复数写法），再在 `src/i18n/index.ts` 的 `LOCALES` 里加一行。界面文字都通过 `t('键')` 取，页面里写死的用 `data-i18n` 标注；转换代码报错时抛 `UserError('键', 参数)`，由界面按当前语言翻译。

新增一个轻量工具：在 `src/converters/` 写转换函数，在 `src/workers/ops.ts` 注册，在 `src/tools/` 写界面并导出 `init()`，最后在 `index.html` 加标签页、在 `src/main.ts` 加一行懒加载。

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm run dev        # 开发服务器，默认 http://localhost:5173
npm test           # 运行测试
npm run build      # 类型检查、构建到 dist/，并准备 LibreOffice 引擎（约 12 秒）
npm run build:web  # 只构建网页，不处理引擎
npm run preview    # 本地预览构建结果
```

用真实 PDF 做一次合并、拆分的端到端检查（会把结果写到 `test-output/`）：

```bash
npx vite-node scripts/smoke-real-pdfs.ts a.pdf b.pdf c.pdf
```

## 部署

`npm run build` 生成的 `dist/` 是纯静态文件，放到任何静态托管上都能用，不需要后端。`vite.config.ts` 里设置了 `base: './'`，部署到子目录也可以。

**Cloudflare Pages（免费）**

1. 在 Cloudflare 控制台选 Workers & Pages → 创建 → Pages → 连接到 Git，选这个仓库
2. 构建命令填 `npm run build`，输出目录填 `dist`
3. 保存后每次推送到 `main` 都会自动重新部署

也可以用命令行直接上传：`npx wrangler pages deploy dist`。

**GitHub Pages（子路径 `/doc-convert-web/`）**

仓库里的 `.github/workflows/deploy-pages.yml` 会在每次推送到 `main` 时测试、构建并部署，站点地址是 `https://<用户名>.github.io/doc-convert-web/`。第一次需要手动开启一次：

1. 打开仓库的 Settings → Pages
2. Build and deployment 下的 Source 选 **GitHub Actions**
3. 到 Actions 页重新运行“部署到 GitHub Pages”，或再推送一次

构建时用环境变量 `BASE_PATH` 指定子路径（工作流里自动设为 `/仓库名/`），本地也可以这样试：`BASE_PATH=/doc-convert-web/ npm run build`。

注意：私有仓库开启 Pages 需要付费的 GitHub 套餐（Pro 或以上），而且 Pages 站点本身是公开的，任何人都能访问。

**其他选择**：Netlify、Vercel 设置相同（构建命令 `npm run build`，输出目录 `dist`）。

## 路线图

- **已完成**：PDF 合并、拆分、整理页面、转图片；图片转 PDF；Word 转 HTML；Excel 与 CSV 互转；GitHub Pages 自动部署；Office 转 PDF（LibreOffice WASM，brotli 预压缩、按内容缓存、跨源隔离）
- **下一步候选**：Markdown 转 Word（docx）、JSON 或表格转 PPT（PptxGenJS）、PDF 加水印和页码、PDF 压缩
- **缩小引擎**：把 soffice.data 里自带的字体移出来按需下载（压缩后约 18 MB，但会改变部分文档用到的后备字体，要先多测文档）；按 Writer、Calc、Impress 单独编译（要从源码编译 LibreOffice）；中文字体按常用字拆分
- **更多字体**：宋体（衬线）、日文、韩文字体按需下载
