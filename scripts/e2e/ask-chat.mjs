// 端到端：问 AI（实时页右栏、会后详情页）真点一遍。假字幕（本机假 Soniox 吐三句英文）+ 假 AI（本机假会员服务器的 chat/completions 流式回一段按格式写的回答）：
// 开始记录 → 字幕出来 → 余额提醒「这是最后一场」还在 → 右栏点「问 AI」→ 字幕行上点「问」引用那一句 → 打字回车问一次 → 回答一点点出来、答完有「依据」「接着问」
// → 点依据里的时间，左边那句字幕亮一下 → 点「接着问」再问一次 → 停止 → 会后详情页「问 AI」里两问都在。
// 用 playwright 的 _electron 从源码启动，测试模式 E2E=1：窗口不上屏、不抢焦点，设置、会员令牌、会议库都在临时目录；不连 api.us-cloud.uk。
// 用法（apps/meetcaption 下，先 pnpm run build:chat）：node scripts/e2e/ask-chat.mjs [截图文件夹]；退出码 0 = 全过。E2E_DARK=1 截深色；
// E2E_COLS=<文件夹> 另把右栏那一格按 2 倍像素截四张（空的、引用一句、答完、场次用完），和画布笔记、ParaRead 的对照图拼在一起比。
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
const SHOTS = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ask-shots-')))
fs.mkdirSync(SHOTS, { recursive: true })
const HOUR = 3600_000
const COLS = process.env.E2E_COLS ? path.resolve(process.env.E2E_COLS) : ''
if (COLS) fs.mkdirSync(COLS, { recursive: true })
const COL_NAMES = { '1-问AI空的': '1-empty', '2-引用一句': '2-quote', '3-答完了': '3-answer', '5-场次用完': '4-error' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const steps = []
const check = (ok, what) => {
  steps.push(`${ok ? '通过' : '没过'}：${what}`)
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) throw new Error(what)
}

/* ---------------- 假会员服务器（含 AI）+ 假 Soniox ---------------- */

const GIST = '对方要你周五之前交第一版设计稿。'
const ANSWER = [
  '覆盖：讲过',
  `要点：${GIST}`,
  '- 时间：对方说的是 Friday，也就是这周五。',
  '- 范围：第一版就行，不要求最终稿，面积公式 $S = \\pi r^2$ 照旧。',
  '- 之后：对方会在下周一回意见。',
  '依据：#1 #2',
  '接着问：周五几点之前交？｜第一版要有哪几页？',
].join('\n')
const ANSWER2 = ['覆盖：没讲到', '要点：会上没说具体几点，按通用做法是下班前。', '- 可以直接问对方要一个时间。', '依据：无', '接着问：无'].join('\n')

const srv = { balance: 1, open: null, n: 0, asks: [], other: 0, calls: [] }
const info = () => ({ kind: 'paid', code: 'MC-TEST-TEST-TEST', balance: srv.balance, devices: 1, sessionMs: 2 * HOUR, trialGranted: false })
const sess = (s) => ({ session: s.token, sessionId: s.id, remainingMs: s.remainingMs, charged: 1, balance: srv.balance, exhausted: Boolean(s.exhausted), idle: false })
const routes = {
  'POST /v1/trial/start': () => [200, { token: 'mcd_e2e', ...info() }],
  'GET /v1/license/status': () => [200, info()],
  'POST /v1/session/start': () => {
    if (srv.balance < 1) return [402, { error: { code: 'no-balance', message: '场次用完了' } }]
    srv.balance--
    srv.open = { token: `mcs_${++srv.n}`, id: srv.n, remainingMs: 2 * HOUR }
    return [200, sess(srv.open)]
  },
  'POST /v1/session/heartbeat': () => (srv.open ? [200, sess(srv.open)] : [401, { error: { code: 'bad-session', message: 'x' } }]),
  'POST /v1/session/end': () => ((srv.open = null), [200, { balance: srv.balance }]),
  'POST /v1/session/asr-key': () => [200, { key: 'fake-soniox-key', maxMs: HOUR }],
}

/** OpenAI 兼容的流式回答：问 AI 的那一问（system 里有「覆盖、要点」的格式）按字慢慢吐，别的（预热、翻译）回一个字 */
function chat(req, res, body) {
  const j = JSON.parse(body || '{}')
  const sys = (j.messages ?? []).filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
  const isAsk = /要点：/.test(sys)
  const text = isAsk ? (srv.asks.length ? ANSWER2 : ANSWER) : 'ok'
  if (isAsk) srv.asks.push(j)
  else srv.other++
  // 不流式的（术语解释这类要 JSON 的）：回一个空的 JSON
  if (!j.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ message: { content: '{"terms":[]}' } }] }))
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const parts = isAsk ? text.match(/[\s\S]{1,6}/g) : [text]
  let i = 0
  const tick = () => {
    if (res.destroyed) return
    if (i < parts.length) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`)
      setTimeout(tick, isAsk ? 40 : 0)
    } else {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
  tick()
}

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const key = `${req.method} ${req.url.split('?')[0]}`
    srv.calls.push(key)
    if (key === 'POST /v1/chat/completions') return chat(req, res, body)
    const [status, out] = routes[key]?.() ?? [404, { error: { code: 'not-found', message: `假服务器没有 ${key}` } }]
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out))
  })
})
// Soniox：连上 1.5 秒后一句一句吐三句英文（定稿 + <end>），之后每秒回一条空结果（不回就当连接死了）
const LINES = ['Please send me the first draft of the design by Friday.', 'It does not need to be final, just the first version.', 'I will get back to you with comments next Monday.']
const wss = new WebSocketServer({ server, path: '/soniox' })
wss.on('connection', (ws) => {
  let n = 0
  let at = 1000
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return
    if (n < LINES.length && Date.now() - started > 1500 + n * 1800) {
      const words = LINES[n++].split(' ')
      const tokens = words.map((w, k) => ({ text: (k ? ' ' : '') + w, is_final: true, start_ms: at + k * 300, end_ms: at + k * 300 + 250 }))
      at += words.length * 300 + 800
      ws.send(JSON.stringify({ tokens: [...tokens, { text: '<end>', is_final: true }] }))
    } else ws.send(JSON.stringify({ tokens: [] }))
  }, 300)
  const started = Date.now()
  ws.on('close', () => clearInterval(timer))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/* ---------------- 启动应用 ---------------- */

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ask-e2e-'))
const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
fs.writeFileSync(
  path.join(userData, 'settings.json'),
  JSON.stringify({ plan: 'member', memberAsr: 'cloud', uiLang: 'zh', captureMic: false, translate: false, assist: { enabled: false }, onboarding: { done: true, shownAt: 1, demo: true }, migrations, saveDir: path.join(userData, 'documents', '会议字幕') }),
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
    MEETCAPTION_HEARTBEAT_MS: '1000',
    // 这一份测的是以前那一套（没带画布笔记 agent 的版本、公开仓库）；借画布笔记 agent 的那一套在 ask-agent.mjs
    MEETCAPTION_NO_AGENT: '1',
  },
  timeout: 60_000,
})
let failed = null
try {
  let win = null
  for (let i = 0; i < 100 && !win; i++) {
    win = app.windows().find((p) => p.url().includes('/control/')) ?? null
    if (!win) await sleep(200)
  }
  if (!win) throw new Error('没等到主窗口')
  await win.waitForLoadState('domcontentloaded')
  if (process.env.E2E_DARK) await win.emulateMedia({ colorScheme: 'dark' })
  await win.setViewportSize({ width: 1180, height: COLS ? 860 : 760 }).catch(() => {})
  // 对照图（E2E_COLS=<文件夹>）：右栏那一格单独按 2 倍像素截一张（和画布笔记、ParaRead 的拼在一起比）
  const cdp = COLS ? await win.context().newCDPSession(win) : null
  const errors = []
  win.on('pageerror', (e) => errors.push(String(e)))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  const shot = async (name) => {
    await win.screenshot({ path: path.join(SHOTS, `${name}.png`) })
    const col = COL_NAMES[name]
    if (!COLS || !col) return
    await win.evaluate(() => document.activeElement?.blur?.())
    await win.mouse.move(300, 400)
    await sleep(600)
    const b = await win.locator('.live-answers').boundingBox()
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 2 } })
    fs.writeFileSync(path.join(COLS, `mc-${col}-${process.env.E2E_DARK ? 'dark' : 'light'}.png`), Buffer.from(data, 'base64'))
  }
  const notice = (text) => win.locator('#notices .callout', { hasText: text })

  // 1. 开始记录：最后一场的提醒还在；字幕出来
  await win.locator('button.home-start').waitFor({ timeout: 30_000 })
  await win.locator('button.home-start').click()
  await notice('这是最后一场').waitFor({ timeout: 30_000 })
  check((await notice('这是最后一场').innerText()).includes('这是最后一场 · 最长 2 小时'), '余额提醒照旧：开最后一场时「这是最后一场 · 最长 2 小时」')
  const lines = win.locator('.tline[data-id]:not(.tline-slide)')
  for (let i = 0; i < 60 && (await lines.count()) < 2; i++) await sleep(250)
  check((await lines.count()) >= 2, `假字幕出来了（${await lines.count()} 段）`)

  // 2. 右栏「问 AI」：空的时候
  await win.locator('.ask-tab').click()
  const panel = win.locator('.live-answers .ask-body')
  await panel.waitFor({ state: 'visible', timeout: 5000 })
  await sleep(400)
  check((await panel.locator('[data-testid=mc-greet] h2').count()) === 1 && (await panel.locator('[data-testid=mc-quick] .qc').count()) >= 2, '问 AI 空的时候：问候（和画布笔记一样的空对话）和输入框上面一排起手问法')
  await shot('1-问AI空的')

  // 3. 字幕第一句上点「问」：引用进输入框
  const first = lines.first()
  await first.hover()
  await first.locator('.ask-line-btn').click()
  await sleep(300)
  const input = panel.locator('textarea')
  check(await input.evaluate((n) => n === document.activeElement), '点「问」以后光标在问 AI 的输入框里')
  check((await panel.locator('.aiin .chipm.lead').innerText()).includes('Please send me the first draft'), '输入框顶上那一张是引用的那句字幕')
  check((await panel.locator('[data-testid=mc-quick] .qc').allInnerTexts()).includes('这句什么意思？'), '引用以后输入框上面那一排是现成问法')
  await shot('2-引用一句')

  // 4. 打字回车问一次：回答一点点出来，答完有依据和接着问
  await input.fill('对方要我什么时候交？')
  await input.press('Enter')
  await panel.getByText('对方要我什么时候交？').first().waitFor({ timeout: 5000 })
  let streamed = false
  for (let i = 0; i < 100; i++) {
    const tx = await panel.innerText()
    if (tx.includes('时间：对方说的是') && !tx.includes('之后：对方会在下周一')) streamed = true
    if (tx.includes('之后：对方会在下周一') && tx.includes('依据')) break
    await sleep(60)
  }
  const after = await panel.innerText()
  check(streamed, '回答是一点点出来的（先出前几条，后面的还没到）')
  check(after.includes(GIST.replace(/。$/, '')), `回答里有要点「${GIST}」`)
  check(after.includes('之后：对方会在下周一回意见'), '三条都出来了')
  check((await panel.locator('.katex').count()) >= 1, '回答里的公式用 KaTeX 画了')
  const bar = panel.locator('[data-testid=mc-answer-bar]').last()
  check((await bar.locator('[data-act^="seg-"]').count()) >= 1, '答完回答下面那排有「依据」（字幕的时间）')
  check((await bar.locator('[data-act=copy]').count()) === 1, '答完回答下面那排有「拷贝」')
  check((await bar.locator('[data-reply]').count()) + (await bar.getAttribute('data-spill') ? 1 : 0) >= 1, '答完有「接着问」（回答下面那排右边）')
  check((await panel.locator('.um-wrap .uq').innerText()).includes('Please send me the first draft'), '发出去那条上面是引用的那句（照读 PDF 问的那一句）')
  check(srv.asks.length === 1 && JSON.stringify(srv.asks[0].messages).includes('Please send me the first draft'), '问到 AI 的那一问带着字幕和引用的那句')
  await shot('3-答完了')

  // 5. 依据里点时间：左边那一句亮一下
  await bar.locator('[data-act^="seg-"]').first().click()
  await sleep(200)
  check((await win.locator('.tline.ask-flash').count()) === 1, '点依据里的时间：左边那句字幕亮一下')
  await sleep(1600)
  await panel.locator('.um-wrap .uq').click()
  await sleep(200)
  check((await win.locator('.tline.ask-flash').count()) === 1, '点发出去那条上面引用的那句：左边那句字幕亮一下')
  // 测试窗口不上屏、没有焦点，网页的 clipboard.writeText 会被拒：记下交给它的字
  await win.evaluate(() => {
    navigator.clipboard.writeText = async (t) => void (window.__copied = t)
  })
  await bar.locator('[data-act=copy]').click()
  await sleep(200)
  const clip = (await win.evaluate(() => window.__copied)) ?? ''
  check(clip.includes(GIST) && clip.includes('- 时间：对方说的是 Friday'), '拷贝：剪贴板里是回答（要点和几条）')

  // 6. 点「接着问」：再问一次（排不下的在 ⋯ 里）
  const reply = bar.locator('[data-reply="周五几点之前交？"]')
  if (await reply.count()) await reply.click()
  else {
    await bar.locator('[data-act=more]').click()
    await win.locator('.cn-ab-menu [data-reply="周五几点之前交？"]').click()
  }
  for (let i = 0; i < 100 && !(await panel.innerText()).includes('会上没说具体几点'); i++) await sleep(80)
  check((await panel.innerText()).includes('会上没说具体几点'), '点「接着问」那句：又问了一次，回答出来了')
  check((await panel.locator('[data-testid=mc-answer]').last().locator('.read .rd').innerText().catch(() => '')).length > 0, '会上没讲到的那一问：回答头那一行写着（照画布笔记回答头的样子）')
  await sleep(500)
  await shot('4-接着问')

  // 7. 这一场用完了（会员额度）：问 AI 用不了，输入框上面写原因，「看看场次」点了才开收费页
  srv.open.remainingMs = 0
  srv.open.exhausted = true
  // 用完后先停云识别、再起本地识别才发这条横幅（member/live.js 的 #swapAsr）；机器忙时本地模型起来要二三十秒
  await notice('场次用完了').waitFor({ timeout: 45_000 })
  for (let i = 0; i < 40 && !(await panel.innerText()).includes('问 AI 不可用'); i++) await sleep(250)
  check((await panel.innerText()).includes('问 AI 不可用'), '场次用完：问 AI 写「问 AI 用不了」和原因')
  check(await input.isDisabled(), '场次用完：输入框不能打字')
  check((await win.locator('.pricing-backdrop.is-open').count()) === 0, '收费页没有自己打开')
  await shot('5-场次用完')
  await panel.getByRole('button', { name: '购买场次' }).click()
  await win.locator('.pricing-backdrop.is-open').waitFor({ timeout: 5000 })
  check(true, '点「看看场次」打开收费页')
  await win.keyboard.press('Escape')
  await sleep(500)

  // 8. 停止 → 会后详情页的问 AI：两问都在
  const sid = await win.evaluate(() => state.live?.sessionId)
  await win.locator('button.btn-danger', { hasText: '停止' }).click()
  for (let i = 0; i < 50 && srv.open; i++) await sleep(200)
  check(srv.open === null, '点停止：这一场结束了')
  await sleep(1500)
  await win.evaluate((id) => go('meeting', { id }), sid)
  await win.locator('button.tab[data-tab="ask"]').click()
  const page = win.locator('.ask-page .ask-body')
  await page.waitFor({ state: 'visible', timeout: 5000 })
  await sleep(500)
  const ptx = await page.innerText()
  check(ptx.includes('对方要我什么时候交？') && ptx.includes('周五几点之前交？') && ptx.includes('会上没说具体几点'), '会后详情页「问 AI」里两问两答都在')
  await shot('6-会后')
  check(errors.length === 0, `主窗口没有报错${errors.length ? `：${errors.join(' | ')}` : ''}`)
} catch (e) {
  failed = e
  console.error(e)
  try {
    const w = app.windows().find((p) => p.url().includes('/control/'))
    if (w) await w.screenshot({ path: path.join(SHOTS, '失败时.png') })
  } catch {}
} finally {
  await Promise.race([app.close(), sleep(15_000)])
  wss.close()
  server.close()
}
console.log(`\n截图：${SHOTS}\n数据：${userData}\n${steps.length} 步，${failed ? '有没过的' : '全过'}`)
process.exit(failed ? 1 : 0)
