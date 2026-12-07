import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',                       // Electron file:// 兼容（手机页也从相对路径拿 assets）
  build: {
    /* 渲染层产物目录。刻意与 electron-builder 的输出目录（dist/，见 package.json
       build.directories.output）分开：
       1) electron-builder 会把自己 output 目录从 app files 里强制排除
          （见 app-builder-lib fileMatcher：会往排除列表 push 一条 outDir 全目录通配），同目录会导致
          渲染层永远进不了 asar → 装完白屏；
       2) emptyOutDir 在同目录时会把已打好的安装包删掉。 */
    outDir: 'app-dist',
    emptyOutDir: true,
    target: 'chrome120',
    /* 两个入口：桌面（index.html）与手机（mobile.html，由 remote-server 从 app-dist 里发出去）。
       ⚠️ 手机页**不复用** style.css，它自己一套（见 mobile.html 的 <style>）。 */
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'index.html'),
        mobile: resolve(process.cwd(), 'mobile.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
