// 问 AI 的对话框打包（chat.vite.config.mjs → src/renderer/chat/dist/）。打出来的不进 git，这几处自动打：
// pnpm start、pnpm run dist:*、electron-builder 的 beforePack（scripts/sherpa-native.mjs 先调它，CI 和 release.mjs 直接跑 electron-builder 也带上）、e2e 脚本。
//   node scripts/build-chat.mjs
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function buildChat() {
  const { build } = await import('vite')
  await build({ configFile: path.join(ROOT, 'chat.vite.config.mjs'), logLevel: 'warn' })
  return path.join(ROOT, 'src/renderer/chat/dist')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const out = await buildChat()
  console.log(`问 AI 的对话框打好了：${out}`)
}
