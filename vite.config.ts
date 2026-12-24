import { defineConfig } from 'vite';

export default defineConfig({
  // 相对路径，方便部署到 GitHub Pages 的子目录或任意静态托管
  base: './',
  build: { target: 'es2022' },
  test: { environment: 'node' },
} as never);
