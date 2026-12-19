import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

/** 完整界面构建：产物不随安装包发布，作为「完整界面资源包」上传到资源仓库供应用联网下载 */
export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer-full'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
  },
});
