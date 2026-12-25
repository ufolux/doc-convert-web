# doc-convert-web

纯前端的文档转换工具箱。所有处理都在浏览器里完成，文件不会上传到任何服务器。

## 功能

| 工具 | 说明 |
| --- | --- |
| 合并 PDF | 多个 PDF 拖入，缩略图预览，拖动或按钮排序，合并下载 |
| 拆分 PDF | 按页码范围（如 `1-3, 5, 8-`）、每页一份、每 N 页一份；可把选中的页合成一个文件；多份输出打包 ZIP |
| 整理页面 | 单页或全部旋转、删除页面、拖动排序、倒序，保存为新 PDF |
| PDF 转图片 | 导出 PNG 或 JPG，72 / 150 / 300 DPI，可指定页码范围，多页打包 ZIP |
| 图片转 PDF | JPG、PNG、WebP、GIF、BMP；A4、Letter、A5 或原图尺寸；可选方向和页边距；带 EXIF 旋转的照片会自动转正；JPG、PNG 原样嵌入不重新压缩 |
| Word 转 HTML | .docx 转为带样式的 HTML（保留标题、列表、表格、粗斜体和图片），可预览、下载 HTML 或纯文本、复制正文代码 |
| Excel ⇄ CSV | .xlsx 转 CSV/TSV（可选工作表或全部打包，默认加 BOM 方便 Excel 打开中文）；CSV 转 .xlsx（自动识别分隔符和 GBK 编码，多个 CSV 合成一个工作簿，数字识别时保留 007、身份证号这类文本） |

页码范围语法：逗号分隔，每段一个文件；`8-` 表示第 8 页到最后，`-3` 表示前 3 页，`5-3` 按倒序；中文逗号、顿号、分号、空格也可以作分隔符。

暂不支持：设置了打开密码的 PDF、旧版 .doc 和 .xls（请先另存为 .docx、.xlsx）。

## 架构

按“三级按需加载”的思路组织，第三级（LibreOffice WebAssembly）尚未开始：

1. **基础应用**：页面框架、标签页、拖放和下载工具。首屏脚本 gzip 后约 6 KB，加样式约 2 KB。
2. **轻量转换引擎**：每个工具是独立的 chunk，第一次打开对应标签页时才下载。pdf-lib、mammoth、read/write-excel-file 都在后台 Web Worker 里按需导入和运行，处理大文件时页面不会卡住。pdf.js 用它自带的 Worker 渲染缩略图和导出图片（需要画布，所以图片编码在主线程）。
3. **重量级 WASM 引擎**（规划中）：Word、Excel、PPT 高保真转 PDF。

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
src/main.ts                按标签页懒加载各个工具
src/tabs.ts                标签页切换，同步到地址栏 #hash（例如 #word）
src/ui.ts                  通用界面工具：拖放、提示、拖动排序
src/tools/                 每个工具的界面（merge、split、organize、pdf2img、img2pdf、word、sheets）
src/converters/            纯转换逻辑，不依赖 DOM，可在 Worker 和 Node 里运行
src/workers/               转换 Worker、操作注册表和主线程调用接口
src/lib/                   主线程用的 pdf.js 渲染和下载工具
tests/                     转换逻辑单元测试和界面测试（Vitest + happy-dom）
scripts/                   用真实 PDF 做端到端检查的脚本
```

新增一个轻量工具：在 `src/converters/` 写转换函数，在 `src/workers/ops.ts` 注册，在 `src/tools/` 写界面并导出 `init()`，最后在 `index.html` 加标签页、在 `src/main.ts` 加一行懒加载。

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm run dev        # 开发服务器，默认 http://localhost:5173
npm test           # 运行测试
npm run build      # 类型检查并构建到 dist/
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

- **已完成**：PDF 合并、拆分、整理页面、转图片；图片转 PDF；Word 转 HTML；Excel 与 CSV 互转；GitHub Pages 自动部署
- **下一步候选**：Markdown 转 Word（docx）、JSON 或表格转 PPT（PptxGenJS）、PDF 加水印和页码、PDF 压缩
- **验证跨源隔离**：引入 coi-serviceworker，确认 GitHub Pages 上 `crossOriginIsolated` 和 `SharedArrayBuffer` 可用（多线程 WASM 的前提）
- **高保真 Office 转 PDF**：先用现成的 LibreOffice WASM 跑通 DOCX → PDF，测量下载量、初始化耗时、内存和中文排版效果，再考虑按 Writer、Calc、Impress 单独编译、Brotli 分块下载、Cache Storage 缓存和字体拆分
