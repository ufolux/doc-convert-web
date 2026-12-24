# doc-convert-web

纯前端的文档转换工具。第一期提供 **PDF 合并** 和 **PDF 拆分**，所有处理都在浏览器里完成，文件不会上传到任何服务器。

## 功能

**合并 PDF**

- 一次拖入或选择多个 PDF，显示首页缩略图、页数和大小
- 拖动卡片或用 ← → 按钮调整顺序，✕ 移除
- 点“合并并下载”得到一个 PDF（文件名为 `第一个文件名_合并.pdf`）

**拆分 PDF**

- 按页码范围：例如 `1-3, 5, 8-`，每段输出一个文件；`8-` 表示第 8 页到最后，`-3` 表示前 3 页，`5-3` 按倒序输出；中文逗号、顿号、分号、空格也可以作分隔符
- 勾选“选中的页合成一个文件”，可以把选中的页按顺序提取成一个 PDF
- 每页一个文件、每 N 页一个文件
- 点击缩略图可以快速增删页码，缩略图上会标出每页进入第几个文件
- 只有一个输出时直接下载 PDF；多个输出时下载 ZIP，同时列出每个文件的单独下载链接

设置了打开密码或加密的 PDF 暂时不支持，会给出提示。

## 技术栈

| 用途 | 库 |
| --- | --- |
| 合并、拆分（读写 PDF 结构） | [pdf-lib](https://pdf-lib.js.org/) |
| 缩略图渲染 | [pdf.js](https://mozilla.github.io/pdf.js/)（`pdfjs-dist`，在 Web Worker 里解析） |
| 多文件打包 | [JSZip](https://stuk.github.io/jszip/) |
| 构建 | [Vite](https://vite.dev/) + TypeScript，无前端框架 |

目录结构：

```
index.html            页面结构
src/main.ts           界面逻辑（标签页、拖放、排序、预览、下载）
src/style.css         样式（自动适配深色模式）
src/lib/pdf.ts        合并、拆分
src/lib/ranges.ts     页码范围解析
src/lib/render.ts     pdf.js 缩略图
src/lib/download.ts   下载、ZIP 打包、文件名工具
tests/                单元测试和界面接线测试（Vitest）
scripts/              用真实 PDF 做端到端检查的脚本
```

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

- **第一期（当前）**：PDF 合并、拆分
- **第二期候选**：PDF 转图片（pdf.js 已在依赖里）、页面旋转和删除、图片合成 PDF、Word 转 HTML（mammoth.js）、Excel 与 CSV 互转（SheetJS）
- **后期**：PPT、Word 转 PDF。浏览器里要做到排版不走样，主要有三条路：把 LibreOffice 编译成 WebAssembly（首次加载几十 MB，中文字体另需打包）；自己解析 OOXML 再渲染（docx-preview、pptx-preview 一类，体积小但复杂版式易走样）；或使用商业 WebAssembly SDK
