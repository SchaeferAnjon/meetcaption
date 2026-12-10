// 问 AI 借画布笔记的 agent（src/agent/index.ts，2026-11-25 方案 B）打包成主进程能 import 的一个 ES 模块：src/agent/dist/agent.mjs。
// MeetCaption 主进程是纯 JS、没有打包器；画布笔记的 agent 和共用包是 TypeScript 源码，所以只给这一块打包（照问 AI 对话框的 chat.vite.config.mjs）。
// Electron 和 Node 自带的模块不打进去；别的（画布笔记的 agent、@cn/*）全打进去。dist/ 不进 git：pnpm start、打包、e2e 前自动打（scripts/build-agent.mjs）。
import path from 'node:path'
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  logLevel: 'warn',
  build: {
    outDir: path.join(here, 'src/agent/dist'),
    emptyOutDir: true,
    target: 'node22',
    ssr: path.join(here, 'src/agent/index.ts'),
    sourcemap: false,
    minify: false,
    rollupOptions: {
      external: ['electron', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      // 画布笔记的代码是按 CommonJS 主进程写的，个别地方用 __dirname（找自带的 OpenCode）：ES 模块里补上
      output: { format: 'es', entryFileNames: 'agent.mjs', banner: "import { fileURLToPath as __mcUrl } from 'node:url'; import { dirname as __mcDir } from 'node:path'; const __filename = __mcUrl(import.meta.url); const __dirname = __mcDir(__filename);" },
    },
  },
  ssr: { noExternal: true },
})
