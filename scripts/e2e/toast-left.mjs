// 提示弹在左栏底部（偏好「提示弹在左栏底部」，task-ga8e5）：会议字幕的提示弹在侧栏最下面、底下那块（状态、设置）上面，往上叠；
// 侧栏收起时贴窗口左下角。真点：侧栏「新建项目」填名字点「创建」（「已创建「…」」）、再建一个（两条叠起来）；收起侧栏再建一个；
// 设置 › 画布笔记「选择库…」选的文件夹已经不在了（「未连接」，出错的样子）。从源码起（E2E=1，窗口不上屏，设置在临时目录）。
// 用法（apps/meetcaption 下）：[E2E_DARK=1] node scripts/e2e/toast-left.mjs [截图文件夹]；退出码 0 = 全过
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
const SHOTS = process.argv[2]
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fails = []
const ok = (what, pass, info = '') => (console.log(pass ? '✔' : '✖', what, info), pass || fails.push(what))
const inside = (a, b) => !!a && !!b && a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5
const apart = (a, b) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5
async function settled(l) {
  let last = ''
  for (let i = 0; i < 40; i++) {
    const b = JSON.stringify(await l.boundingBox())
    if (b === last && b !== 'null') return
    last = b
    await sleep(120)
  }
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-toast-'))
const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ plan: 'own', uiLang: 'zh', captureMic: false, onboarding: { done: true, shownAt: 1 }, migrations, saveDir: path.join(userData, 'documents', '会议字幕') }))
const app = await _electron.launch({
  executablePath: path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  args: ['.'],
  cwd: ROOT,
  env: { ...process.env, E2E: '1', MEETCAPTION_USERDATA: userData, MEETCAPTION_NO_EXTERNAL: '1' },
  timeout: 60_000,
})
const find = async (part) => {
  for (let i = 0; i < 100; i++) {
    const w = app.windows().find((p) => p.url().includes(part))
    if (w) return w
    await sleep(200)
  }
  throw new Error(`没等到窗口 ${part}`)
}
async function newProject(win, name, wait = true) {
  // 侧栏展开时点侧栏里那一行；收起时从 ⌘K 找「新建项目」
  const row = win.locator('#sidebar').getByText('新建项目', { exact: true }).first()
  if (await row.isVisible()) await row.click()
  else {
    await win.keyboard.press('Meta+k')
    await win.keyboard.type('新建项目')
    await sleep(300)
    await win.keyboard.press('Enter')
  }
  const dlg = win.locator('[role="dialog"]').last()
  await dlg.locator('input').first().fill(name)
  await dlg.getByRole('button', { name: '创建' }).click()
  const t = win.locator('.toast', { hasText: `已创建「${name}」` })
  await t.waitFor({ timeout: 15000 })
  if (wait) {
    await sleep(200)
    await settled(t)
  }
  return t
}

try {
  const win = await find('/control/')
  await win.waitForLoadState('domcontentloaded')
  // 深色：换页面的 prefers-color-scheme（测试模式下系统外观改不了，同 ui-text-shots.mjs）
  if (process.env.E2E_DARK) await win.emulateMedia({ colorScheme: 'dark' })
  await win.setViewportSize({ width: 1180, height: 760 }).catch(() => {})
  await sleep(2500)
  // 第一次打开的主窗口导览：跳过
  if (await win.locator('.tour-skip').count()) await win.locator('.tour-skip').click()
  await win.locator('.tour').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
  // 成了的提示 2.6 秒收起：接着马上再建一个，两条同时在
  const a = await newProject(win, '周三组会', false)
  const b = await newProject(win, '德语课', false)
  await sleep(300) // 进场动画（--dur-slow）走完
  const side = await win.locator('#sidebar').boundingBox()
  const foot = await win.locator('#sidebar .sidebar-footer').boundingBox()
  const main = await win.locator('#main').boundingBox()
  const ta = await a.boundingBox()
  const tb = await b.boundingBox()
  ok('两条都在侧栏里', inside(ta, side) && inside(tb, side), JSON.stringify({ ta, tb, side }))
  ok('不压中间、不压侧栏底下那块', apart(ta, main) && apart(tb, main) && apart(ta, foot) && apart(tb, foot))
  ok('新的在下面、贴着底下那块上面 8，旧的往上叠', tb.y >= ta.y + ta.height && Math.abs(foot.y - 8 - (tb.y + tb.height)) <= 1, JSON.stringify({ tb, foot }))
  ok('宽跟着侧栏（两边各让 8）', Math.abs(tb.x - (side.x + 8)) <= 1 && Math.abs(tb.width - (side.width - 16)) <= 1)
  if (SHOTS) await win.screenshot({ path: path.join(SHOTS, 'meetcaption-展开.png') })

  // 收起侧栏（侧栏顶上那颗），再建一个：贴窗口左下角
  await sleep(3000)
  await win.locator('#sidebar .sidebar-top button').first().click()
  await win.waitForFunction(() => document.querySelector('.app').classList.contains('sidebar-collapsed'))
  const c = await newProject(win, '读书会')
  const tc = await c.boundingBox()
  const vh = await win.evaluate(() => innerHeight)
  ok('侧栏收起：贴窗口左下角（离左、离底 8），宽同收起前的侧栏', Math.abs(tc.x - 8) <= 1 && Math.abs(vh - 8 - (tc.y + tc.height)) <= 1 && Math.abs(tc.width - (side.width - 16)) <= 1, JSON.stringify(tc))
  if (SHOTS) await win.screenshot({ path: path.join(SHOTS, 'meetcaption-收起.png') })

  // 设置 › 画布笔记：选的文件夹不在了 → 「未连接」（出错的样子）
  // 选了以后库被挪走了（路径不在了）：连不上
  const notVault = path.join(os.tmpdir(), `mc-gone-${Date.now()}`)
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, notVault)
  await win.evaluate(() => window.app.openSettings())
  const sw = await find('/settings/')
  await sw.waitForLoadState('domcontentloaded')
  if (process.env.E2E_DARK) await sw.emulateMedia({ colorScheme: 'dark' })
  await sleep(1200)
  await sw.locator('#nav .nav-item', { hasText: '画布笔记' }).click()
  await sw.getByRole('button', { name: '选择库…' }).click()
  const err = sw.locator('.toast', { hasText: '未连接' })
  await err.waitFor({ timeout: 15000 }).catch(() => {})
  if (await err.count()) {
    await settled(err)
    const sside = await sw.locator('.app-sidebar').boundingBox()
    ok('设置窗口：出错的提示在侧栏里', inside(await err.boundingBox(), sside))
    ok('出错的样子（data-type=error）', (await err.getAttribute('data-type')) === 'error')
    if (SHOTS) await sw.screenshot({ path: path.join(SHOTS, 'meetcaption-设置-出错.png') })
  } else ok('设置 › 画布笔记 选错文件夹出了「未连接」', false, JSON.stringify(await sw.locator('.toast').allInnerTexts()))
} finally {
  await app.close().catch(() => {})
  fs.rmSync(userData, { recursive: true, force: true })
}
if (fails.length) {
  console.log(`没过 ${fails.length} 项：${fails.join('；')}`)
  process.exit(1)
}
console.log('全部通过')
