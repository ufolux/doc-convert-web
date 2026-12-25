import { UserError } from './errors';

type Mammoth = typeof import('mammoth');

let mammothPromise: Promise<Mammoth> | null = null;
/** mammoth 的浏览器版本体积较大，只在第一次用到时加载。 */
function loadMammoth(): Promise<Mammoth> {
  mammothPromise ??= import('mammoth/mammoth.browser.js').then((m) => (m.default ?? m) as Mammoth);
  return mammothPromise;
}

export interface WordResult {
  /** 完整的 HTML 文档，图片以 data URI 内嵌。 */
  html: string;
  /** 只有正文部分的 HTML。 */
  body: string;
  text: string;
  warnings: string[];
}

const STYLE = `
  body { max-width: 820px; margin: 40px auto; padding: 0 20px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; line-height: 1.7; color: #1c2233; }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; margin: 1em 0; }
  td, th { border: 1px solid #c8ccd8; padding: 6px 10px; vertical-align: top; }
  td > p:first-child, th > p:first-child { margin-top: 0; }
  td > p:last-child, th > p:last-child { margin-bottom: 0; }
  h1, h2, h3 { line-height: 1.3; }
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export async function docxToHtml(bytes: ArrayBuffer, title = 'document'): Promise<WordResult> {
  const mammoth = await loadMammoth();
  let body: string;
  let text: string;
  let warnings: string[];
  try {
    const r = await mammoth.convertToHtml({ arrayBuffer: bytes }, { externalFileAccess: false });
    body = r.value;
    warnings = r.messages.map((m) => m.message);
    text = (await mammoth.extractRawText({ arrayBuffer: bytes.slice(0) })).value;
  } catch {
    throw new UserError('无法读取这个文件。目前只支持 .docx，旧版 .doc 请先另存为 .docx');
  }
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>
`;
  return { html, body, text, warnings };
}
