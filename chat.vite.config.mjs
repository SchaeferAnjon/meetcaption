// 问 AI 的对话框打包（只打这一块，MeetCaption 别的界面照旧是普通脚本）：src/renderer/chat/index.jsx → src/renderer/chat/dist/chat.js + chat.css，
// IIFE（普通 <script> 加载，挂 window.mcChat），React 和共用的 @cn/ai-chat 都打进去。dist/ 不进 git：pnpm start、打包（beforePack）、e2e 前自动打。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  logLevel: 'warn',
  build: {
    outDir: path.join(here, 'src/renderer/chat/dist'),
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: false,
    // 引擎标志的 PNG 也内嵌（页面的 CSP 只许 data: 和本地文件的图）
    assetsInlineLimit: 1 << 20,
    lib: {
      entry: path.join(here, 'src/renderer/chat/index.jsx'),
      formats: ['iife'],
      name: 'mcChat',
      fileName: () => 'chat.js',
      cssFileName: 'chat',
    },
  },
})
