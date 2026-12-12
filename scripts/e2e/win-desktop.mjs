// 端到端（Windows 真桌面，2026-12-11）：不开测试模式，会议字幕的窗口照常显示在桌面上；按钮用系统真鼠标点（win-real.exe），
// 截图用 Snipaste 和系统整屏截图（排除在截图外的窗口两种都截不到）。只能在 Windows 的桌面会话里跑（计划任务 LogonType Interactive，屏幕不能锁）。
// 四件事，每件截图存到输出文件夹：
//   1 录屏：开着录屏时 Snipaste 截得到主窗口、截不到字幕条和答题框；录完「画面一变就截一张」不因主窗口字幕滚动多截
//   2 答题框：用真鼠标点答题框上的「重新回答」「拷贝」
//   3 会员余额：最后一场 → 还剩 10 分钟 → 用完 → 点「购买场次」→ 收费页 → 点「购买 1 场」→ 付完款接回云识别
//   4 AI 回答：面试时对方话说一半，点「让 AI 回答」先写「对方可能在问」；网课同学提问标「同学提问」，点同学那句只答同学的
// 测装好的打包版：MEETCAPTION_E2E_APP=<MeetCaption.exe>。数据在临时目录；会员服务器、Soniox、AI 都是这个脚本在本机起的假服务（同 answer-feed.mjs）。
// SNIPASTE_EXE=<Snipaste.exe> 时第 1 件另用 Snipaste 截（snip --full -o 文件）。
// MEETCAPTION_E2E_SRC=<源码文件夹> 时改从源码起（那里的 node_modules\electron），用来在 Windows 上验还没打包的修正。
// 用法：node scripts/e2e/win-desktop.mjs <输出文件夹> [1,2,3,4]；退出码 0 = 全过。结果另写 <输出文件夹>/result.json。
import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const OUT = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mc-desktop-')))
const ONLY = new Set((process.argv[3] ?? '1,2,3,4').split(','))
const SRC = process.env.MEETCAPTION_E2E_SRC
const APP = SRC ? path.join(SRC, 'node_modules/electron/dist/electron.exe') : process.env.MEETCAPTION_E2E_APP
const SNIPASTE = process.env.SNIPASTE_EXE
if (process.platform !== 'win32' || !APP) {
  console.error('只在 Windows 上跑，要给 MEETCAPTION_E2E_APP=<装好的 MeetCaption.exe> 或 MEETCAPTION_E2E_SRC=<源码文件夹>')
  process.exit(2)
}
fs.mkdirSync(OUT, { recursive: true })
const HOUR = 3600_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 30_000) => {
  const tryOnce = () => Promise.resolve().then(fn).catch(() => false) // fn 可以是普通函数，也可以回 Promise
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await tryOnce()) return true
  return Boolean(await tryOnce())
}
const result = { app: APP, src: SRC ?? null, started: new Date().toISOString(), parts: {} }
let part = null
const check = (ok, what, extra) => {
  part.steps.push({ ok: Boolean(ok), what, ...(extra ? { extra } : {}) })
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) throw new Error(what)
}
// 记下没过但接着往下走（后面的步骤还要截图作证），这一件最后算没过
const soft = (ok, what, extra) => {
  part.steps.push({ ok: Boolean(ok), what, ...(extra ? { extra } : {}) })
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) part.softFail = (part.softFail ?? []).concat(what)
}
const note = (what) => (part.notes.push(what), console.log(`  · ${what}`))

/* ---------------- win-real.exe：真鼠标、整屏截图、截图排除标志 ---------------- */

const REAL = path.join(OUT, 'win-real.exe')
if (!fs.existsSync(REAL)) {
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
  execFileSync(csc, ['/nologo', `/out:${REAL}`, '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', path.join(HERE, 'win-real.cs')], { stdio: 'inherit' })
}
const real = (...args) => execFileSync(REAL, args.map(String), { encoding: 'utf8', timeout: 30_000 }).trim()
let shotN = 0
// 系统整屏截图（和 Snipaste 一样走屏幕，排除在截图外的窗口截不到）
const screenShot = (name) => {
  const f = path.join(OUT, `${String(++shotN).padStart(2, '0')}-${name}.png`)
  real('shot', f)
  return path.basename(f)
}
// Snipaste 的命令行：全屏截一张存成文件（Snipaste 没在跑时它自己先起来）
const snipaste = async (name) => {
  if (!SNIPASTE) return null
  const f = path.join(OUT, `${String(++shotN).padStart(2, '0')}-${name}-Snipaste.png`)
  spawnSync(SNIPASTE, ['snip', '--full', '-o', f], { timeout: 20_000 })
  for (let i = 0; i < 40 && !fs.existsSync(f); i++) await sleep(250)
  return fs.existsSync(f) ? path.basename(f) : null
}

/* ---------------- 假会员服务器（含 AI）+ 假 Soniox ---------------- */

const srv = { balance: 5, open: null, n: 0, hb: {}, paid: false, calls: [], chats: [], soniox: [] }
const resetSrv = (balance) => Object.assign(srv, { balance, open: null, hb: {}, paid: false, calls: [], chats: [] })
const info = () => ({ kind: 'paid', code: 'MC-TEST-TEST-TEST', balance: srv.balance, devices: 1, sessionMs: 2 * HOUR, trialGranted: false })
const sess = (s) => ({ session: s.token, sessionId: s.id, remainingMs: s.remainingMs, charged: 1, balance: srv.balance, exhausted: Boolean(s.exhausted), idle: false })
const routes = {
  'POST /v1/trial/start': () => [200, { token: 'mcd_e2e', ...info() }],
  'GET /v1/license/status': () => [200, info()],
  'POST /v1/session/start': () => {
    if (srv.balance < 1) return [402, { error: { code: 'no-balance', message: '场次用完了' } }]
    srv.balance--
    srv.open = { token: `mcs_${++srv.n}`, id: srv.n, remainingMs: 2 * HOUR, exhausted: false }
    srv.hb = {}
    return [200, sess(srv.open)]
  },
  'POST /v1/session/heartbeat': () => (srv.open ? (Object.assign(srv.open, srv.hb), [200, sess(srv.open)]) : [401, { error: { code: 'bad-session', message: 'x' } }]),
  'POST /v1/session/end': () => ((srv.open = null), [200, { balance: srv.balance }]),
  'POST /v1/session/asr-key': () => [200, { key: 'fake-soniox-key', maxMs: HOUR }],
  'POST /v1/checkout': () => [200, { url: 'https://checkout.invalid/e2e', claim: 'c1' }],
  'GET /v1/checkout/c1': () => [200, srv.paid ? { status: 'paid', ...info() } : { status: 'pending' }],
}
// AI 回什么（同 answer-feed.mjs）：没听清时先写「对方可能在问」，同学的提问答同学的
function reply(body) {
  const sys = body.messages?.find((m) => m.role === 'system')?.content ?? ''
  if (/Reply with the single word OK/.test(sys)) return 'OK'
  if (body.response_format) return '{"tr":"","chunks":[],"terms":[]}'
  if (!/实时答题助手/.test(sys)) return '{}'
  if (/你只写接着往下说的/.test(sys)) return /一位同学/.test(sys) ? '【再补一句】So the teacher will probably say it is about stability.' : '【想做的事】I want to work on infrastructure at a bigger scale.'
  if (/一位同学/.test(sys)) return '要点：学习率变小是为了收敛\n【讲清原因】Smaller steps stop the updates from jumping around the minimum.'
  if (/对方可能在问/.test(sys)) return '对方可能在问：你为什么离开上一家公司\n要点：想做更大规模的基础设施\n【离开原因】The payments API is stable now, so most of my work there is maintenance.'
  if (/老师刚问了一个问题/.test(sys)) return '要点：步子太大会来回跳\n【先说结论】If the steps stay large, the updates keep jumping over the minimum.'
  return '要点：先介绍自己\n【背景】I am a backend engineer working on payments.'
}
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    const key = `${req.method} ${req.url.split('?')[0]}`
    srv.calls.push(key)
    if (key === 'POST /v1/chat/completions') {
      const b = JSON.parse(body)
      srv.chats.push(b)
      const text = reply(b)
      if (!b.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const piece of text.match(/[\s\S]{1,12}/g)) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
        await sleep(40)
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      return res.end()
    }
    const [status, out] = routes[key]?.() ?? [404, { error: { code: 'not-found', message: `假服务器没有 ${key}` } }]
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out))
  })
})
const wss = new WebSocketServer({ server, path: '/soniox' })
const conns = new Set()
let clock = 0
wss.on('connection', (ws) => {
  const c = { open: true }
  srv.soniox.push(c)
  conns.add(ws)
  const timer = setInterval(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ tokens: [] })), 1000)
  ws.on('close', () => ((c.open = false), conns.delete(ws), clearInterval(timer)))
})
const sonioxOpen = () => srv.soniox.filter((c) => c.open).length
const say = (text) => {
  const words = text.split(' ')
  const tokens = words.map((w, i) => ({ text: (i ? ' ' : '') + w, is_final: true, start_ms: clock + i * 300, end_ms: clock + i * 300 + 250 }))
  clock += words.length * 300 + 1500
  for (const ws of conns) if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ tokens: [...tokens, { text: '<end>', is_final: true }] }))
}
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/* ---------------- 启动装好的应用（不开测试模式：窗口照常上屏）---------------- */

const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true, canvasLinks: true }
let app = null
let stdout = ''
let appName = ''
async function launch(name, extra = {}) {
  // 上一件没退干净的会议字幕先关掉（这台电脑只用来测试）
  spawnSync('taskkill', ['/IM', 'MeetCaption.exe', '/F'], { stdio: 'ignore' })
  await sleep(1500)
  const userData = path.join(OUT, `userdata-${name}`)
  fs.rmSync(userData, { recursive: true, force: true })
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({ plan: 'member', memberAsr: 'cloud', uiLang: 'zh', captureMic: false, translate: false, onboarding: { done: true, shownAt: 1, demo: true }, migrations, saveDir: path.join(userData, 'documents', '会议字幕'), ...extra }),
  )
  stdout = ''
  appName = name
  app = await _electron.launch({
    executablePath: APP,
    args: SRC ? ['.'] : [],
    cwd: SRC ?? undefined,
    env: {
      ...process.env,
      MEETCAPTION_USERDATA: userData,
      MEETCAPTION_API: `http://127.0.0.1:${port}`,
      MEETCAPTION_SONIOX_URL: `ws://127.0.0.1:${port}/soniox`,
      MEETCAPTION_FAKE_SYSTEM: path.join(ROOT, 'test/fixtures/local-asr-en.wav'),
      MEETCAPTION_NO_EXTERNAL: '1',
      MEETCAPTION_NO_NOTIFY: '1',
    },
    timeout: 90_000,
  })
  app.process().stdout?.on('data', (d) => (stdout += d))
  app.process().stderr?.on('data', (d) => (stdout += d))
  let win = null
  for (let i = 0; i < 150 && !win; i++, await sleep(200)) win = app.windows().find((p) => p.url().includes('/control/'))
  if (!win) throw new Error('没等到主窗口')
  await win.waitForLoadState('domcontentloaded')
  await front()
  return { win, userData }
}
async function close() {
  if (!app) return
  await Promise.race([app.close().catch(() => {}), sleep(15_000)])
  fs.writeFileSync(path.join(OUT, `app-${appName}.log`), stdout) // 应用自己打印的，没过时查原因用
  spawnSync('taskkill', ['/IM', 'MeetCaption.exe', '/F'], { stdio: 'ignore' })
  app = null
}
// 主窗口叫到最前面（桌面上可能还开着别的程序）
const front = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => /\/control\//.test(x.webContents.getURL()))
    w.show()
    w.moveTop()
    w.focus()
  })
const findPage = async (part, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const p = app.windows().find((x) => x.url().includes(part))
    if (p) return p
  }
  throw new Error(`没等到窗口 ${part}`)
}
// 我们每个窗口：哪一种、在不在屏幕上、位置（物理像素）、Electron 说挡没挡、系统窗口号
const ourWindows = () =>
  app.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows().map((w) => {
      const url = w.webContents.getURL()
      const kind = /\/control\//.test(url) ? 'control' : /\/overlay\//.test(url) ? 'overlay' : /\/answer\//.test(url) ? 'answer' : /\/settings\//.test(url) ? 'settings' : 'other'
      const h = w.getNativeWindowHandle()
      const b = w.getBounds()
      const tl = screen.dipToScreenPoint({ x: b.x, y: b.y })
      const br = screen.dipToScreenPoint({ x: b.x + b.width, y: b.y + b.height })
      return { kind, visible: w.isVisible(), protected: w.isContentProtected(), focused: w.isFocused(), px: [Math.round(tl.x), Math.round(tl.y), Math.round(br.x - tl.x), Math.round(br.y - tl.y)], hwnd: String(h.length >= 8 ? h.readBigUInt64LE(0) : h.readUInt32LE(0)) }
    }),
  )
const byKind = async () => Object.fromEntries((await ourWindows()).filter((w) => w.kind !== 'other').map((w) => [w.kind, w]))
const affinityOf = async () => {
  const w = await byKind()
  const a = JSON.parse(real('aff', ...Object.values(w).map((x) => x.hwnd)))
  return Object.fromEntries(Object.entries(w).map(([k, x]) => [k, { ...a[x.hwnd], onScreen: x.visible, px: x.px }]))
}

// 页面里一个元素的中心 → 屏幕物理像素；看那个点上最上面是不是这个窗口（被别的窗口挡住真人也点不到）
async function pointOf(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 30_000 })
  await locator.scrollIntoViewIfNeeded().catch(() => {})
  const box = await locator.boundingBox()
  if (!box) throw new Error('元素没有位置')
  const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  const inside = box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.w && box.y + box.height <= vp.h
  const p = await app.evaluate(
    ({ BrowserWindow, screen }, { url, x, y }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)
      const b = w.getContentBounds()
      const z = w.webContents.getZoomFactor()
      const s = screen.dipToScreenPoint({ x: b.x + x * z, y: b.y + y * z })
      const h = w.getNativeWindowHandle()
      return { x: Math.round(s.x), y: Math.round(s.y), hwnd: String(h.length >= 8 ? h.readBigUInt64LE(0) : h.readUInt32LE(0)) }
    },
    { url: page.url(), x: box.x + box.width / 2, y: box.y + box.height / 2 },
  )
  return { ...p, box, viewport: vp, inside }
}
async function realClick(page, locator, what) {
  let p = await pointOf(page, locator)
  // 移过去以后再量一次：刚启动时横幅（快捷键被占用）晚一点出来，把下面的按钮往下挤；真人也是看准了再按
  for (let i = 0; i < 5; i++) {
    if (!p.inside) throw new Error(`「${what}」在窗口可见范围外（按钮 ${JSON.stringify(p.box)}，窗口内容 ${p.viewport.w}×${p.viewport.h}）`)
    real('move', p.x, p.y)
    await sleep(450) // 答题框在 Windows 上靠轮询鼠标位置才接收点击
    const again = await pointOf(page, locator)
    if (Math.abs(again.x - p.x) <= 2 && Math.abs(again.y - p.y) <= 2) break
    note(`「${what}」挪了位置（${p.x},${p.y} → ${again.x},${again.y}），重新对准`)
    p = again
  }
  const hit = JSON.parse(real('hit', p.x, p.y))
  if (hit.hwnd !== p.hwnd) {
    const ws = (await ourWindows()).filter((w) => w.visible).map((w) => `${w.kind} ${w.px.join(',')}`)
    throw new Error(`「${what}」被别的窗口挡住了（点 (${p.x}, ${p.y}) 上最上面是「${hit.title}」；我们的窗口（物理像素 x,y,宽,高）：${ws.join('；')}）`)
  }
  real('click', p.x, p.y)
  return p
}

/* ---------------- 1. 录屏时截图 ---------------- */

async function partRecording() {
  // 设置里「共享屏幕时隐藏」关掉：没录屏时截图里能看到字幕条在哪，录屏时它照样被藏起来（用户 12 月 10 日定的就是录屏时藏）
  const { win, userData } = await launch('1', { hideFromScreenShare: false })
  resetSrv(5)
  const lines = [
    'Okay, so let us start with the second section of the paper.',
    'The main result is that the error drops when the step size shrinks.',
    'Please send me the revised draft by next Friday.',
    'Then we can discuss the experiments on Tuesday.',
    'Has everyone seen the new figure on page four?',
    'The blue line is the baseline and the red line is our method.',
    'We ran each setting five times and averaged the results.',
    'Questions about the setup before we move on?',
  ]
  let k = 0
  const pump = setInterval(() => say(lines[k++ % lines.length]), 2500)
  try {
    await realClick(win, win.locator('button.home-start'), '开始记录')
    check(await until(async () => (await win.locator('button.btn-danger', { hasText: '停止' }).count()) === 1, 30_000), '真鼠标点「开始记录」：开始了')
    await sleep(6000)
    const a0 = await affinityOf()
    check(a0.control.affinity === 0 && a0.overlay.onScreen, `没录屏：主窗口和字幕条都在屏幕上（截图排除标志：主窗口 ${a0.control.affinity}、字幕条 ${a0.overlay.affinity}）`, a0)
    const s0 = screenShot('没录屏-系统截图')
    const n0 = await snipaste('没录屏')
    note(`没录屏时截图：${[s0, n0].filter(Boolean).join('、')}（字幕条在 ${a0.overlay.px.join(',')}）`)

    const rec = win.locator('button.live-rec')
    await realClick(win, rec, '录屏')
    check(await until(async () => (await rec.getAttribute('aria-pressed')) === 'true', 30_000), '真鼠标点「录屏」：开始录')
    await sleep(3000)
    const a1 = await affinityOf()
    check(a1.control.affinity === 0 && a1.control.onScreen, `录屏中：主窗口在屏幕上、截得到（截图排除标志 ${a1.control.affinity}）`, a1)
    check(a1.overlay.onScreen && a1.overlay.affinity === 17, `录屏中：字幕条在屏幕上，但排除在截图外（标志 ${a1.overlay.affinity}）`)
    check(a1.answer.affinity === 17, `录屏中：答题框排除在截图外（标志 ${a1.answer.affinity}，在不在屏幕上：${a1.answer.onScreen}）`)
    const s1 = screenShot('录屏中-系统截图')
    const n1 = await snipaste('录屏中')
    note(`录屏中截图：${[s1, n1].filter(Boolean).join('、')}（字幕条在 ${a1.overlay.px.join(',')}，主窗口在 ${a1.control.px.join(',')}）`)
    check(!SNIPASTE || Boolean(n1), 'Snipaste 截好了图')

    // 主窗口在最前面、字幕一直在滚，录 70 秒
    for (let i = 0; i < 7; i++) {
      await sleep(10_000)
      const w = await byKind()
      if (!w.control.focused) await front()
    }
    await realClick(win, rec, '录屏（停）')
    check(await until(async () => (await rec.getAttribute('aria-pressed')) === 'false', 30_000), '再点「录屏」：停了')
    const a2 = await affinityOf()
    check(a2.control.affinity === 0 && a2.overlay.affinity === 0, `停了录屏：主窗口、字幕条都回到截得到（设置里关了共享屏幕时隐藏；标志 ${a2.control.affinity}、${a2.overlay.affinity}）`)
    await realClick(win, win.locator('button.btn-danger', { hasText: '停止' }), '停止')
    clearInterval(pump)

    // 停止后应用对录屏「画面一变就截一张」，截图进这一场的 slides
    const root = path.join(userData, 'documents', '会议字幕')
    const sessionFile = () => {
      const all = []
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name)
          if (e.isDirectory()) walk(p)
          else if (e.name === 'session.json') all.push(p)
        }
      }
      if (fs.existsSync(root)) walk(root)
      return all.map((f) => ({ f, s: JSON.parse(fs.readFileSync(f, 'utf8')) })).find((x) => x.s.recordings?.length)
    }
    check(await until(async () => sessionFile()?.s.recordings.every((r) => r.frames !== undefined || r.framesError), 180_000), '停止后从录屏里截画面做完了')
    const { f, s } = sessionFile()
    const r = s.recordings[0]
    const slides = (s.slides ?? []).filter((x) => String(x.file).startsWith('slides/'))
    const fronts = (r.front ?? []).filter(([, rect]) => rect).length
    const lengthMs = r.endAt - r.startAt
    note(`录屏 ${r.file}：长 ${Math.round(lengthMs / 1000)} 秒，记下主窗口在最前面的位置 ${fronts} 次（${JSON.stringify((r.front ?? []).slice(0, 3))}…），截了 ${r.frames} 张`)
    for (const x of slides) fs.copyFileSync(path.join(path.dirname(f), x.file), path.join(OUT, `录屏截出来的-${path.basename(x.file)}`))
    check(fronts >= 1, '录屏时记下了主窗口在最前面占的那块')
    check(r.frames <= 2, `70 多秒里桌面没变、只有主窗口字幕在滚：截了 ${r.frames} 张（不多出一堆）`)
    // 对照：同一段录屏不跳过主窗口那块，用应用里同一个截画面程序再跑一遍
    const without = await app
      .evaluate(async ({ app: a }, { file, durationMs }) => {
        const p = process.getBuiltinModule('path')
        const req = process.getBuiltinModule('module').createRequire(p.join(a.getAppPath(), 'src/main/video/worker.js'))
        const { VideoWorker } = req(p.join(a.getAppPath(), 'src/main/video/worker.js'))
        const { scanFrames } = req(p.join(a.getAppPath(), 'src/main/video/frames.js'))
        const worker = new VideoWorker()
        const at = []
        try {
          await scanFrames({ worker, file, durationMs, onFrame: (ms) => at.push(ms) })
        } finally {
          worker.close()
        }
        return at.length
      }, { file: path.join(path.dirname(f), r.file), durationMs: lengthMs })
      .catch((e) => `没跑成：${e.message}`)
    note(`对照：同一段录屏不跳过主窗口那块会截 ${without} 张`)
    part.data = { recording: r, slides: slides.map((x) => x.file), without }
  } finally {
    clearInterval(pump)
  }
}

/* ---------------- 2 + 4. AI 回答、答题框真鼠标点 ---------------- */

async function partAnswer(doClicks, doFeed) {
  // 答题框照常对截图隐藏的话截图里看不到它，所以这一件把「共享屏幕时隐藏」关掉（录屏时照样藏，见第 1 件）
  const { win } = await launch('4', { hideFromScreenShare: false, assist: { enabled: true, auto: true, withScreen: false } })
  resetSrv(5)
  const askBtn = win.locator('button:visible', { hasText: '让 AI 回答' }).first()
  const stopBtn = win.locator('button.btn-danger', { hasText: '停止' })
  const userOf = (b) => b.messages.at(-1).content
  /* 面试：话说一半 */
  await realClick(win, win.locator('button.mode-card[data-mode="interview"]'), '面试')
  await realClick(win, win.locator('button.home-start'), '开始面试')
  check(await until(async () => conns.size === 1 && (await stopBtn.count()) === 1), '真鼠标点「面试」「开始」：开始面试，云识别连上了')
  say('Tell me a bit about yourself and what you have been working on recently?')
  check(await until(async () => (await win.locator('article.answer').count()) >= 1), '对方问「介绍一下自己」：自动回答出了一张卡')
  await until(async () => (await win.locator('article.answer:not(.is-streaming)').count()) >= 1, 10_000)
  say('Nice, Kafka, okay. And why you leave, uh, the last, the')
  check(await until(async () => (await win.getByText('why you leave', { exact: false }).count()) >= 1), '字幕里出了话说一半的那句')
  await sleep(800)
  await front()
  await realClick(win, askBtn, '让 AI 回答')
  const guess = win.locator('article.answer .answer-guess').first()
  check(await until(async () => (await guess.isVisible()) && /你为什么离开上一家公司/.test(await guess.innerText())), '真鼠标点「让 AI 回答」：回答卡先写「对方可能在问：你为什么离开上一家公司」')
  check(await until(async () => /I want to work on infrastructure at a bigger scale\./.test(await win.locator('article.answer').first().innerText())), '第二段接上了')
  const ans = await findPage('/answer/')
  check(await until(async () => /你为什么离开上一家公司/.test(await ans.locator('.card.latest .guess').innerText())), '答题框最新一张也先写「对方可能在问」')
  const aw = await affinityOf()
  check(aw.answer.onScreen, `答题框在屏幕上（位置 ${aw.answer.px.join(',')}）`)
  note(`面试截图：${screenShot('面试-对方可能在问')}`)

  if (doClicks) {
    // 答题框：真鼠标点「重新回答」，应用重新发答题请求；点「拷贝」，剪贴板里是这张卡的回答
    const n0 = srv.chats.length
    await realClick(ans, ans.locator('.card.latest .meta .regen'), '答题框上的「重新回答」')
    check(await until(() => srv.chats.slice(n0).some((b) => /实时答题助手/.test(b.messages?.[0]?.content ?? ''))), '真鼠标点答题框的「重新回答」：重新发了答题请求')
    await until(async () => !(await ans.locator('.card.latest.live').count()), 10_000)
    await sleep(1200)
    await app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await realClick(ans, ans.locator('.card.latest .meta .copy'), '答题框上的「拷贝」')
    const flat = (x) => x.replace(/\s+/g, ' ').trim()
    const clip = flat(await app.evaluate(({ clipboard }) => clipboard.readText()))
    const shown = flat(await ans.locator('.card.latest .body').innerText())
    check(clip.length > 10 && (shown.includes(clip.slice(0, 30)) || clip.includes(shown.slice(0, 30))), `真鼠标点答题框的「拷贝」：剪贴板里是这张卡的回答（${clip.slice(0, 80)}）`)
    note(`答题框点过以后：${screenShot('答题框-点过重新回答和拷贝')}`)
  }
  await realClick(win, stopBtn, '停止')
  check(await until(() => srv.open === null, 20_000), '点停止：这一场结束了')
  if (!doFeed) return

  /* 网课：老师问、同学紧接着问 */
  await realClick(win, win.locator('#sidebar [data-nav="home"]'), '侧栏「首页」')
  await realClick(win, win.locator('button.mode-card[data-mode="class-system"]'), '网课')
  await realClick(win, win.locator('button.home-start'), '开始上网课')
  check(await until(async () => conns.size >= 1 && (await stopBtn.count()) === 1), '真鼠标点「网课」「开始」：开始上网课')
  say('Okay, so thinking about what we just derived on the board, why does the learning rate have to shrink over time? Take a minute.')
  await until(async () => (await win.getByText('learning rate have to shrink', { exact: false }).count()) >= 1)
  say('Sorry, is this going to be on the midterm?')
  const line = (text) => win.locator('.tline', { hasText: text }).last()
  check(await until(async () => (await line('going to be on the midterm').locator('.tline-q').count()) === 1), '同学那句标了提问')
  check((await line('going to be on the midterm').locator('.tline-q').innerText()).trim() === '同学提问', '同学那句的标签写「同学提问」')
  check((await line('going to be on the midterm').locator('.tline-who').innerText()).trim() === '同学', '同学那句的说话人写「同学」')
  check((await line('learning rate have to shrink').locator('.tline-q').innerText()).trim() === '提问', '老师那句的标签写「提问」')
  note(`网课截图：${screenShot('网课-同学提问标签')}`)
  const n1 = srv.chats.length
  await front()
  await realClick(win, askBtn, '让 AI 回答')
  check(await until(() => srv.chats.slice(n1).some((b) => /实时答题助手/.test(b.messages[0].content))), '真鼠标点「让 AI 回答」：发了答题请求')
  const hot = srv.chats.slice(n1).find((b) => /实时答题助手/.test(b.messages[0].content))
  check(/老师刚问了一个问题/.test(hot.messages[0].content) && /learning rate have to shrink/.test(userOf(hot)), '答的是老师那句，不是后面同学问的')
  // 答题框的「问：」写老师问的那句，不是他接着补的「Take a minute.」
  const qLines = () => ans.locator('.card .q-src').allInnerTexts()
  soft(await until(async () => (await qLines()).some((x) => /learning rate have to shrink over time\?$/.test(x.trim())), 10_000), `答题框「问：」写老师问的那句（${JSON.stringify(await qLines())}）`)
  await until(async () => (await win.locator('article.answer:not(.is-streaming)').count()) >= 1, 10_000)
  const n2 = srv.chats.length
  await realClick(win, line('going to be on the midterm'), '同学那句')
  check(await until(() => srv.chats.slice(n2).some((b) => /一位同学刚问了老师/.test(b.messages[0].content))), '真鼠标点同学那句：照样答，提示词写「一位同学刚问了老师一个问题」')
  const stu = srv.chats.slice(n2).find((b) => /一位同学刚问了老师/.test(b.messages[0].content))
  check(!/learning rate/.test(userOf(stu).split('同学问老师的问题：')[1] ?? ''), '问题里只有同学那句，不带前面老师的话')
  check(await until(async () => /学习率变小是为了收敛/.test(await win.locator('.qbox').first().innerText())), '那句下面展开了回答')
  await sleep(800)
  note(`点同学那句以后：${screenShot('网课-点同学那句')}`)
  await realClick(win, stopBtn, '停止')
  await until(() => srv.open === null, 20_000)
}

/* ---------------- 3. 会员余额 ---------------- */

async function partMember() {
  const { win } = await launch('3')
  resetSrv(1)
  const notice = (text) => win.locator('#notices .callout', { hasText: text })
  await realClick(win, win.locator('button.home-start'), '开始记录')
  check(await until(async () => (await win.locator('button.btn-danger', { hasText: '停止' }).count()) === 1, 30_000), '真鼠标点「开始记录」：开始了')
  check(await until(() => srv.open !== null, 30_000), `会员服务器开了这一场（余额剩 ${srv.balance}）`)
  await notice('这是最后一场').waitFor({ timeout: 45_000 })
  check((await notice('这是最后一场').innerText()).includes('这是最后一场 · 最长 2 小时'), '真鼠标点「开始记录」：提示「这是最后一场 · 最长 2 小时」')
  check(await until(() => sonioxOpen() === 1), '用会员云识别')
  note(`截图：${screenShot('会员-最后一场')}`)

  // 心跳 30 秒一次（不开测试模式调不快）
  srv.hb = { remainingMs: 9 * 60_000 + 40_000 }
  await notice('还剩').waitFor({ timeout: 45_000 })
  check((await notice('还剩').innerText()).includes('这一场的 AI 还剩 10 分钟'), '只剩不到 10 分钟：提示「这一场的 AI 还剩 10 分钟」')
  note(`截图：${screenShot('会员-还剩10分钟')}`)

  srv.hb = { remainingMs: 0, exhausted: true }
  await notice('场次用完了').waitFor({ timeout: 45_000 })
  check((await notice('场次用完了').innerText()).includes('场次用完了 · 翻译和答题先暂停，字幕和录音照常'), '用完了：横幅「场次用完了 · 翻译和答题先暂停，字幕和录音照常」')
  check(await until(async () => (await win.locator('.pricing-backdrop.is-open').count()) === 0, 3000), '收费页没有自己弹出来')
  note(`截图：${screenShot('会员-场次用完了')}`)

  await front()
  await realClick(win, notice('场次用完了').locator('button', { hasText: '购买场次' }), '横幅上的「购买场次」')
  await win.locator('.pricing-backdrop.is-open').waitFor({ timeout: 5000 })
  await sleep(600)
  const buy = win.locator('.pricing-btn.btn-primary')
  const bp = await pointOf(win, buy)
  const size = await app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find((x) => /\/control\//.test(x.webContents.getURL()))
    return { window: w.getBounds(), workArea: screen.getDisplayMatching(w.getBounds()).workArea, scale: screen.getDisplayMatching(w.getBounds()).scaleFactor }
  })
  note(`收费页：「${(await buy.innerText()).trim()}」按钮在 ${JSON.stringify(bp.box)}，窗口内容 ${bp.viewport.w}×${bp.viewport.h}，窗口 ${JSON.stringify(size)}`)
  part.data = { buyButton: bp, size }
  note(`截图：${screenShot('会员-收费页')}`)
  check((await buy.innerText()).includes('购买 1 场'), '真鼠标点「购买场次」：收费页打开，选好单买 1 场')

  // 收费页开着、还在记录：心跳 30 秒一次照来。真鼠标点进授权码框、真键盘输一半，等下一次心跳，看输的还在不在
  const codeBox = win.locator('.pricing-code-input')
  await realClick(win, codeBox, '授权码输入框')
  real('type', 'MC-ABCD')
  await sleep(300)
  const typed = await codeBox.inputValue()
  check(typed === 'MC-ABCD', `真键盘在授权码框里输了一半：${JSON.stringify(typed)}`)
  note(`截图：${screenShot('会员-授权码输了一半')}`)
  const buyHandle = await buy.elementHandle()
  const hbs = () => srv.calls.filter((c) => c === 'POST /v1/session/heartbeat').length
  const hb0 = hbs()
  check(await until(() => hbs() > hb0, 45_000), '收费页开着时来了一次心跳')
  await sleep(800)
  const kept = await codeBox.inputValue()
  const focused = await codeBox.evaluate((x) => document.activeElement === x)
  const sameBtn = await buyHandle.evaluate((x) => x.isConnected)
  note(`心跳以后的截图：${screenShot('会员-心跳以后')}`)
  soft(kept === 'MC-ABCD' && focused && sameBtn, `心跳以后收费页没重画：输了一半的授权码还在（${JSON.stringify(kept)}）、光标还在框里（${focused}）、「购买」还是原来那个按钮（${sameBtn}）`)
  await codeBox.fill('')
  await realClick(win, buy, '收费页上的「购买 1 场」')
  // 结账网址：MEETCAPTION_NO_EXTERNAL 时应用不打开浏览器，网址只回给界面，这里由脚本当作付完款
  check(await until(() => srv.calls.includes('POST /v1/checkout'), 10_000), '真鼠标点「购买 1 场」：开了结账')
  srv.balance += 1
  srv.paid = true
  await notice('场次加上了').waitFor({ timeout: 90_000 })
  check((await notice('场次加上了').innerText()).includes('场次加上了 · 已经换回云识别'), '付完款：提示「场次加上了 · 已经换回云识别…」')
  const toast = win.locator('.toast', { hasText: '付款成功' })
  await toast.waitFor({ timeout: 10_000 })
  const card = (await win.locator('.member-card-count b').innerText()).trim()
  check((await toast.innerText()).includes('现在剩 0 场') && card === '0', `「付款成功」的余额和会员卡一样都是 0 场（会员卡：${card}）`)
  note(`截图：${screenShot('会员-付完款')}`)
  if (await win.locator('.pricing-backdrop.is-open').count()) await win.keyboard.press('Escape')
  await sleep(600)
  check(await until(async () => (await win.locator('.status-chip', { hasText: '识别 会员云' }).count()) === 1, 40_000), '侧栏识别写回「会员云」')
  note(`截图：${screenShot('会员-接回云识别')}`)
  await realClick(win, win.locator('button.btn-danger', { hasText: '停止' }), '停止')
}

/* ---------------- 跑 ---------------- */

const parts = [
  ['1', '录屏时截图', () => partRecording()],
  ['4', 'AI 回答和答题框', () => partAnswer(ONLY.has('2'), true)],
  ['2', '答题框真鼠标点', () => (ONLY.has('4') ? null : partAnswer(true, false))],
  ['3', '会员余额', () => partMember()],
]
let bad = 0
for (const [id, name, run] of parts) {
  if (!ONLY.has(id)) continue
  part = result.parts[id] = { name, steps: [], notes: [] }
  console.log(`\n===== ${id} ${name}`)
  try {
    const r = run()
    if (r === null) {
      delete result.parts[id]
      continue
    }
    await r
    if (part.softFail) throw new Error(part.softFail.join('；'))
    part.ok = true
  } catch (e) {
    part.ok = false
    part.error = e.message
    bad++
    console.error(`✖ ${e.message}`)
    // 应用还开着时截图、记下各窗口位置和主窗口里的横幅，再关
    try {
      note(`没过时的截图：${screenShot(`第${id}件-没过时`)}`)
      if (app) {
        part.failWindows = await ourWindows()
        const page = app.windows().find((x) => x.url().includes('/control/'))
        part.failNotices = page ? await page.locator('#notices .callout').allInnerTexts() : null
        part.failEngine = page ? await page.evaluate(() => document.querySelector('.home-start, button.btn-danger')?.innerText ?? null) : null
        note(`没过时的窗口：${JSON.stringify(part.failWindows.map((w) => [w.kind, w.visible, w.px]))}；横幅：${JSON.stringify(part.failNotices)}`)
      }
    } catch (e2) {
      note(`没过时截图、记位置没成：${e2.message}`)
    }
  } finally {
    await close().catch(() => {})
  }
}
result.finished = new Date().toISOString()
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 1))
wss.close()
server.close()
console.log(`\n${Object.values(result.parts).map((p) => `${p.name}：${p.ok ? '过' : '没过'}（${p.steps.filter((s) => s.ok).length} 步过）`).join('；')}\n输出：${OUT}`)
process.exit(bad ? 1 : 0)
