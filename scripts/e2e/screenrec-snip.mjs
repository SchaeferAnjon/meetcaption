// 端到端：录屏时主窗口能被截图软件截到（2026-12-10 用户定：开着录屏用 Snipaste 截不到主窗口，露出下面的软件）。
// 1. 真点「开始记录」「录屏」：录着时主窗口、设置不挡（截图软件看得见），字幕条和答题框照旧挡；停了录屏字幕条照「共享屏幕时隐藏」还挡着。
//    另外直接问系统（Snipaste 这类软件看的就是它）：Mac 上 CGWindowList 的 kCGWindowSharingState，主窗口 ≠ 0（能截）、字幕条 = 0（截不到）；
//    Windows 上 GetWindowDisplayAffinity，主窗口 = 0（能截）、字幕条 ≠ 0（截不到）。
// 2. 「画面一变就截一张」跳过主窗口：ffmpeg 造一段 4 分钟的录屏（每 30 秒翻一页，60～180 秒主窗口在右边、字幕每 6 秒滚一行），
//    用应用里真的截画面 worker（隐藏窗口里的 <video>）跑两遍：带上主窗口在最前面的时间（front）截 8 张，和每页一张一样；不带会多截。
// 用 playwright 的 _electron 从源码启动，测试模式 E2E=1：窗口不上屏、不抢焦点，设置和会议库都在临时目录；会员服务器、Soniox 是本机假的。
// 录屏会真录这台电脑的屏幕（存在临时目录、测完删掉），要「屏幕录制」权限；没有权限第 1 步会说清楚停下。
// 用法（apps/meetcaption 下）：node scripts/e2e/screenrec-snip.mjs；退出码 0 = 全过。没有 ffmpeg 的机器（Windows）用 SNIP_VIDEO=<别处造好的 录屏-造.mp4>，
// 造一份：SNIP_KEEP_VIDEO=<存到哪> node scripts/e2e/screenrec-snip.mjs。测打包版见下面的 MEETCAPTION_E2E_APP。
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
const HOUR = 3600_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await fn()) return true
  return Boolean(await fn())
}
const check = (ok, what) => {
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) throw new Error(what)
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-snip-e2e-'))

/* ---------------- 假会员服务器 + 假 Soniox（只要能开一场）---------------- */

const srv = { balance: 5, open: null, n: 0 }
const info = () => ({ kind: 'paid', code: 'MC-TEST-TEST-TEST', balance: srv.balance, devices: 1, sessionMs: 2 * HOUR, trialGranted: false })
const sess = (s) => ({ session: s.token, sessionId: s.id, remainingMs: 2 * HOUR, charged: 1, balance: srv.balance, exhausted: false, idle: false })
const routes = {
  'POST /v1/trial/start': () => [200, { token: 'mcd_e2e', ...info() }],
  'GET /v1/license/status': () => [200, info()],
  'POST /v1/session/start': () => (srv.balance--, (srv.open = { token: `mcs_${++srv.n}`, id: srv.n }), [200, sess(srv.open)]),
  'POST /v1/session/heartbeat': () => (srv.open ? [200, sess(srv.open)] : [401, { error: { code: 'bad-session', message: 'x' } }]),
  'POST /v1/session/end': () => ((srv.open = null), [200, { balance: srv.balance }]),
  'POST /v1/session/asr-key': () => [200, { key: 'fake-soniox-key', maxMs: HOUR }],
}
const server = http.createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    const [status, out] = routes[`${req.method} ${req.url.split('?')[0]}`]?.() ?? [404, { error: { code: 'not-found', message: 'x' } }]
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out))
  })
})
const wss = new WebSocketServer({ server, path: '/soniox' })
wss.on('connection', (ws) => {
  const timer = setInterval(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ tokens: [] })), 1000)
  ws.on('close', () => clearInterval(timer))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/* ---------------- 造一段录屏：每 30 秒翻一页，60～180 秒主窗口在右边、字幕每 6 秒滚一行 ---------------- */

const VW = 640
const VH = 360
const DUR = 240
const video = process.env.SNIP_VIDEO || path.join(tmp, '录屏-造.mp4')
const MAIN = [0.55, 0, 0.45, 1] // 主窗口占的那一块（比例）
function frame(sec) {
  const px = Buffer.alloc(VW * VH * 3, 235)
  const page = Math.floor(sec / 30)
  // 课件：几行深色的「字」，每页位置和长短不一样
  for (let line = 0; line < 6; line++) {
    const y = 40 + line * 45 + (page % 3) * 8
    const x0 = 40 + ((page * 37 + line * 23) % 80)
    const len = 260 + ((page * 53 + line * 31) % 200)
    for (let yy = y; yy < y + 16; yy++) for (let x = x0; x < Math.min(VW, x0 + len); x++) px.fill(30, (yy * VW + x) * 3, (yy * VW + x) * 3 + 3)
  }
  if (sec >= 60 && sec < 180) {
    // 主窗口：白底，一行行字幕，每 6 秒往上滚一行
    const x0 = Math.round(MAIN[0] * VW)
    const shift = Math.floor(sec / 6)
    for (let y = 0; y < VH; y++) {
      const row = Math.floor(y / 18) + shift
      const ink = y % 18 > 4 && y % 18 < 12
      for (let x = x0; x < VW; x++) {
        const v = ink && x < x0 + 40 + ((row * 97) % 220) ? 50 : 252
        px.fill(v, (y * VW + x) * 3, (y * VW + x) * 3 + 3)
      }
    }
  }
  return px
}
if (!process.env.SNIP_VIDEO) {
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${VW}x${VH}`, '-r', '1', '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '5', video], { stdio: ['pipe', 'inherit', 'inherit'] })
  for (let s = 0; s < DUR; s++) if (!ff.stdin.write(frame(s))) await new Promise((r) => ff.stdin.once('drain', r))
  ff.stdin.end()
  await new Promise((r, j) => ff.on('close', (c) => (c === 0 ? r() : j(new Error(`ffmpeg 退出码 ${c}`)))))
  if (process.env.SNIP_KEEP_VIDEO) fs.copyFileSync(video, process.env.SNIP_KEEP_VIDEO)
}

/* ---------------- 启动应用 ---------------- */

const userData = path.join(tmp, 'userdata')
fs.mkdirSync(userData)
const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
fs.writeFileSync(
  path.join(userData, 'settings.json'),
  JSON.stringify({ plan: 'member', memberAsr: 'cloud', uiLang: 'zh', captureMic: false, translate: false, onboarding: { done: true, shownAt: 1, demo: true }, migrations, saveDir: path.join(userData, 'documents', '会议字幕') }),
)
// MEETCAPTION_E2E_APP=<装好的打包版的可执行文件>（Windows 的 MeetCaption.exe、Mac 的 .app/Contents/MacOS/MeetCaption）：测打包版；不给就从源码起
const packaged = process.env.MEETCAPTION_E2E_APP
const electronBin = packaged || (process.platform === 'darwin' ? path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron') : require('electron'))
const app = await _electron.launch({
  executablePath: electronBin,
  args: packaged ? [] : ['.'],
  cwd: ROOT,
  env: {
    ...process.env,
    E2E: '1',
    MEETCAPTION_USERDATA: userData,
    MEETCAPTION_API: `http://127.0.0.1:${port}`,
    MEETCAPTION_SONIOX_URL: `ws://127.0.0.1:${port}/soniox`,
    MEETCAPTION_FAKE_SYSTEM: path.join(ROOT, 'test/fixtures/local-asr-en.wav'),
  },
  timeout: 60_000,
})

// 我们的每个窗口：哪一种（看网址）、Electron 说挡没挡、系统里的窗口号
const windows = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => {
      const url = w.webContents.getURL()
      const kind = /\/control\//.test(url) ? 'control' : /\/overlay\//.test(url) ? 'overlay' : /\/answer\//.test(url) ? 'answer' : /\/settings\//.test(url) ? 'settings' : 'other'
      const h = w.getNativeWindowHandle()
      return { kind, protected: w.isContentProtected(), cg: Number(String(w.getMediaSourceId()).split(':')[1]), hwnd: process.platform === 'win32' ? String(h.length >= 8 ? h.readBigUInt64LE(0) : h.readUInt32LE(0)) : null }
    }),
  )
const byKind = async () => Object.fromEntries((await windows()).filter((w) => w.kind !== 'other').map((w) => [w.kind, w]))

// Mac：系统里每个窗口的 kCGWindowSharingState（0 = 截图、录屏、共享屏幕都看不到）
const SWIFT = path.join(tmp, 'sharing.swift')
fs.writeFileSync(
  SWIFT,
  `import CoreGraphics
import Foundation
let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
var out: [String: Int] = [:]
for w in list {
  if let n = w[kCGWindowNumber as String] as? Int, let s = w[kCGWindowSharingState as String] as? Int { out[String(n)] = s }
}
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`,
)
const sharing = () => JSON.parse(execFileSync('swift', [SWIFT], { encoding: 'utf8', timeout: 120_000 }))
// Windows：每个窗口的 GetWindowDisplayAffinity（0 = 截图、录屏都看得到；0x11 = 排除在截图外）
const affinity = (hwnds) =>
  JSON.parse(
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);'; $o = @{}; foreach ($h in @(${hwnds.join(',')})) { $a = [uint32]0; [void][W.U]::GetWindowDisplayAffinity([IntPtr]::new([long]$h), [ref]$a); $o["$h"] = $a }; $o | ConvertTo-Json -Compress`,
      ],
      { encoding: 'utf8', timeout: 60_000 },
    ),
  )

let failed = null
try {
  let win = null
  for (let i = 0; i < 100 && !win; i++, await sleep(200)) win = app.windows().find((p) => p.url().includes('/control/'))
  if (!win) throw new Error('没等到主窗口')
  await win.waitForLoadState('domcontentloaded')

  /* ---- 1. 录屏时主窗口能截、字幕条照旧挡 ---- */
  const perm = await app.evaluate(({ systemPreferences }) => (process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'))
  check(perm === 'granted', `开发版 Electron 有屏幕录制权限（现在是 ${perm}；没有就去系统设置里给「Electron」打开）`)
  const start = win.locator('button.home-start')
  await start.waitFor({ timeout: 30_000 })
  await start.click()
  const recBtn = win.locator('button.live-rec')
  await recBtn.waitFor({ state: 'visible', timeout: 30_000 })
  let w0 = await byKind()
  check(w0.control.protected === false && w0.overlay.protected === true && w0.answer.protected === true, '开始记录、还没录屏：主窗口不挡，字幕条和答题框照「共享屏幕时隐藏」挡着')
  await recBtn.click()
  check(await until(async () => (await recBtn.getAttribute('aria-pressed')) === 'true', 30_000), '点「录屏」：开始录')
  const w1 = await byKind()
  check(w1.control.protected === false, '录屏中：主窗口不挡（Snipaste 截得到）')
  check(w1.overlay.protected === true && w1.answer.protected === true, '录屏中：字幕条和答题框照旧挡')
  if (process.platform === 'darwin') {
    const st = sharing()
    check(st[w1.control.cg] !== undefined && st[w1.control.cg] !== 0, `系统里主窗口可以被截图（kCGWindowSharingState = ${st[w1.control.cg]}）`)
    check(st[w1.overlay.cg] === 0, `系统里字幕条截不到（kCGWindowSharingState = ${st[w1.overlay.cg]}）`)
  } else if (process.platform === 'win32') {
    const af = affinity([w1.control.hwnd, w1.overlay.hwnd, w1.answer.hwnd])
    check(af[w1.control.hwnd] === 0, `系统里主窗口可以被截图（GetWindowDisplayAffinity = ${af[w1.control.hwnd]}）`)
    check(af[w1.overlay.hwnd] !== 0 && af[w1.answer.hwnd] !== 0, `系统里字幕条、答题框截不到（GetWindowDisplayAffinity = ${af[w1.overlay.hwnd]}、${af[w1.answer.hwnd]}）`)
  }
  await sleep(2500)
  await recBtn.click()
  check(await until(async () => (await recBtn.getAttribute('aria-pressed')) === 'false', 30_000), '再点「录屏」：停了')
  const w2 = await byKind()
  check(w2.control.protected === false && w2.overlay.protected === true, '停了录屏：主窗口照样能截，字幕条照「共享屏幕时隐藏」还挡着')

  /* ---- 2. 截画面跳过主窗口那一块（真的截画面 worker）---- */
  const scan = (front) =>
    app.evaluate(
      async (_e, { workerFile, framesFile, file, front }) => {
        // evaluate 里不能 import()：用 Node 的 require 读 ES 模块（Electron 45 的 Node 22 支持）
        const req = process.getBuiltinModule('module').createRequire(workerFile)
        const { VideoWorker } = req(workerFile)
        const { scanFrames } = req(framesFile)
        const worker = new VideoWorker()
        const at = []
        try {
          await scanFrames({ worker, file, durationMs: 240_000, front, onFrame: (ms) => at.push(ms) })
        } finally {
          worker.close()
        }
        return at
      },
      { workerFile: path.join(ROOT, 'src/main/video/worker.js'), framesFile: path.join(ROOT, 'src/main/video/frames.js'), file: video, front },
    )
  const withFront = await scan([[0, null], [60_000, MAIN], [180_000, null]])
  const without = await scan(undefined)
  const pages = (at) => at.map((ms) => Math.floor(ms / 30_000))
  console.log(`  带主窗口位置：截了 ${withFront.length} 张（${withFront.map((ms) => ms / 1000 + ' 秒').join('、')}）；不带：${without.length} 张`)
  check(withFront.length === 8 && new Set(pages(withFront)).size === 8, '带上主窗口在最前面的时间：8 页各截一张，字幕滚动一张不多')
  check(without.length > withFront.length, `不跳过主窗口那块会多截（${without.length} 张对 ${withFront.length} 张），说明测的是真问题`)
} catch (e) {
  failed = e
  console.error(e.message)
} finally {
  await app.close().catch(() => {})
  server.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
