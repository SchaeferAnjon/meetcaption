// 问 AI 借画布笔记的 agent 打包（agent.vite.config.mjs → src/agent/dist/agent.mjs）。打出来的不进 git，这几处自动打：
// pnpm start、pnpm run dist:*、electron-builder 的 beforePack（scripts/sherpa-native.mjs 先调它）、e2e 脚本。
// 公开仓库（scripts/public-export.mjs 导出的）没有 apps/notes：不打，主进程照旧用以前的问 AI（class/ask.js）。
//   node scripts/build-agent.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NOTES_AGENT = path.resolve(ROOT, '../notes/src/main/agent/index.ts')

export async function buildAgent() {
  if (!fs.existsSync(NOTES_AGENT)) return null
  const { build } = await import('vite')
  await build({ configFile: path.join(ROOT, 'agent.vite.config.mjs'), logLevel: 'warn' })
  return path.join(ROOT, 'src/agent/dist/agent.mjs')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const out = await buildAgent()
  console.log(out ? `问 AI 的 agent 打好了：${out}` : '没有画布笔记的 agent（公开仓库）：不打，问 AI 用以前的那一套')
}
