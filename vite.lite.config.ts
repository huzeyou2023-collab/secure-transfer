import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

/** 简易界面构建：随安装包发布（安装版与便携版默认使用） */
export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer-lite'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/renderer/lite.html'),
    },
  },
  server: {
    port: 5173,
  },
});
