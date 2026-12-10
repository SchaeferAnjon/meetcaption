// 测试集跑问 AI 新路用的那一块（agent-path.ts，TypeScript）打成 Node 能直接 import 的一个 ES 模块：dist/agent-path.mjs（不进 git，run.mjs --ask agent 时自动打）
import path from 'node:path'
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  logLevel: 'warn',
  build: {
    outDir: path.join(here, 'dist'),
    emptyOutDir: true,
    target: 'node22',
    ssr: path.join(here, 'agent-path.ts'),
    sourcemap: false,
    minify: false,
    rollupOptions: { external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)], output: { format: 'es', entryFileNames: 'agent-path.mjs' } },
  },
  ssr: { noExternal: true },
})
