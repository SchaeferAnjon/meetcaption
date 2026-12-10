// 界面文字施工（task-7p6yu，家族术语）的修前修后截图：从源码起（E2E=1，窗口不上屏，设置在临时目录，会员不连线上），
// 浅色、深色各一套：首页、设置每一页（按左栏顺序）。深色换页面的 prefers-color-scheme（测试模式下系统外观改不了）。
// 用法（apps/meetcaption 下）：node scripts/e2e/ui-text-shots.mjs <截图文件夹> <before|after>
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
const [dir, tag = 'after'] = process.argv.slice(2)
if (!dir) throw new Error('用法：node scripts/e2e/ui-text-shots.mjs <截图文件夹> <before|after>')
fs.mkdirSync(dir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

for (const theme of ['light', 'dark']) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-uitext-'))
  const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({ plan: 'own', uiLang: 'zh', captureMic: false, onboarding: { done: true, shownAt: 1 }, migrations, saveDir: path.join(userData, 'documents', '会议字幕') }),
  )
  const app = await _electron.launch({
    executablePath: path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: ['.'],
    cwd: ROOT,
    env: { ...process.env, E2E: '1', MEETCAPTION_USERDATA: userData, MEETCAPTION_NO_EXTERNAL: '1' },
    timeout: 60_000,
  })
  try {
    const find = async (part) => {
      for (let i = 0; i < 100; i++) {
        const w = app.windows().find((p) => p.url().includes(part))
        if (w) return w
        await sleep(200)
      }
      throw new Error(`没等到窗口 ${part}`)
    }
    const win = await find('/control/')
    await win.waitForLoadState('domcontentloaded')
    await win.emulateMedia({ colorScheme: theme })
    await win.setViewportSize({ width: 1180, height: 760 }).catch(() => {})
    await sleep(2500)
    await win.screenshot({ path: path.join(dir, `meetcaption-${theme}-01-首页-${tag}.png`) })
    await win.evaluate(() => window.app.openSettings())
    const sw = await find('/settings/')
    await sw.waitForLoadState('domcontentloaded')
    await sw.emulateMedia({ colorScheme: theme })
    await sleep(1200)
    const items = sw.locator('#nav .nav-item')
    const n = await items.count()
    for (let i = 0; i < n; i++) {
      await items.nth(i).click()
      await sleep(600)
      await sw.screenshot({ path: path.join(dir, `meetcaption-${theme}-set-${String(i + 1).padStart(2, '0')}-${tag}.png`) })
    }
    console.log(theme, '设置', n, '页')
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(userData, { recursive: true, force: true })
  }
}
