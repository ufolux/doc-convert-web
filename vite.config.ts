import { defineConfig } from 'vite';

export default defineConfig({
  // 部署到子路径时用 BASE_PATH 指定，例如 GitHub Pages 的 /doc-convert-web/。
  // 不设置时用相对路径，放到任意静态托管的任意目录都能用。
  base: process.env.BASE_PATH || './',
  build: { target: 'es2022' },
  test: { environment: 'node' },
} as never);
