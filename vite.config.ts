import { defineConfig, type Plugin } from 'vite';

/**
 * 首屏要等语言包下载完才显示文字。语言包是 main.js 运行后才开始下载的，这里在 HTML 里加一小段脚本，
 * 按同样的规则（地址栏 ?lang=、上次选的、浏览器语言）先猜出语言，提前预加载那一份，省掉一次往返。
 * 猜错也没关系，main.js 仍会加载正确的那份。规则和 src/i18n/index.ts 的 matchLocale 保持一致。
 */
function preloadLocale(): Plugin {
  return {
    name: 'preload-locale',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const map: Record<string, string> = {};
        for (const chunk of Object.values(ctx.bundle ?? {})) {
          const m = chunk.type === 'chunk' && chunk.facadeModuleId?.match(/\/i18n\/locales\/([\w-]+)\.ts$/);
          if (m) map[m[1]] = chunk.fileName;
        }
        const script = `<script>(function(){var m=${JSON.stringify(map)},q=new URLSearchParams(location.search).get("lang"),s=null;try{s=localStorage.getItem("doc-lang")}catch(e){}var t=[q,s].concat(navigator.languages||[navigator.language]).filter(Boolean),c="en";for(var i=0;i<t.length;i++){var g=t[i].toLowerCase(),b=g.split("-")[0],r=null;if(b=="zh")r=/hant|tw|hk|mo/.test(g)?"zh-TW":"zh-CN";else if(b=="pt")r="pt-BR";else for(var k in m)if(k.toLowerCase()==b)r=k;if(r&&m[r]){c=r;break}}var l=document.createElement("link");l.rel="modulepreload";l.href=new URL(m[c],document.baseURI).href;document.head.appendChild(l)})()</script>`;
        return html.replace('</head>', `    ${script}\n  </head>`);
      },
    },
  };
}

export default defineConfig({
  // 部署到子路径时用 BASE_PATH 指定，例如 GitHub Pages 的 /doc-convert-web/。
  // 不设置时用相对路径，放到任意静态托管的任意目录都能用。
  base: process.env.BASE_PATH || './',
  build: { target: 'es2022' },
  // Worker 用 ES 模块格式，这样 Worker 里的动态 import 也能拆分成按需加载的 chunk
  worker: { format: 'es' },
  plugins: [preloadLocale()],
  test: { environment: 'node' },
} as never);
