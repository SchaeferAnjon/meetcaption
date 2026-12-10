// 端到端：问 AI 借画布笔记的 agent 那一套（2026-11-25 方案 B，class/askAgent.js + src/agent）真点一遍。
// 假字幕（本机假 Soniox 吐三句英文）+ 画布笔记的假引擎（CN_AI_FAKE=1：Claude Code 那几家换成假的，照 CN_FAKE_SCRIPT 一步步调我们的工具）
// + 假会员服务器（MeetCaption 那一家走内置工具循环：第一次回一行工具调用，拿到字幕再答）+ 一个临时的画布笔记库（Git）和画布笔记设置目录：
// 开始记录 → 右栏「问 AI」默认是 Claude Code、有全能模式和记笔记两行 → 引用一句问「刚才讲了什么」：步骤里读了字幕、回答里的时间点一下左边那句亮
// → 「记个待办」：上课记录末尾「问 AI」那一节多一条、一次提交、点撤回回原样 → 打开记笔记问一句：问答写进上课记录 → 全能模式下要删文件：两颗按钮、点「不要」不删
// → 换成「MeetCaption 会员」再问：内置工具循环调了字幕工具、答出来带时间点 → 「+」新对话、钟表里切回之前那段
// → 对话存在画布笔记的设置目录里、地方是那篇上课记录（handoff.json 留给画布笔记那边的 e2e 接着问）。
// 用 playwright 的 _electron 从源码启动，测试模式 E2E=1：窗口不上屏、不抢焦点，设置、会议库、画布笔记的库和设置目录都在临时目录。
// 用法（apps/meetcaption 下）：node scripts/e2e/ask-agent.mjs [截图文件夹]；退出码 0 = 全过。E2E_DARK=1 截深色。
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { buildChat } from '../build-chat.mjs'
import { buildAgent } from '../build-agent.mjs'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright')

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
const SHOTS = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-shots-')))
fs.mkdirSync(SHOTS, { recursive: true })
const DARK = Boolean(process.env.E2E_DARK)
const HOUR = 3600_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const steps = []
const check = (ok, what) => {
  steps.push(`${ok ? '通过' : '没过'}：${what}`)
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) throw new Error(what)
}
const until = async (fn, ms = 20_000, step = 150) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return v
    await sleep(step)
  }
}

if (!process.env.E2E_NO_BUILD) {
  await buildChat()
  await buildAgent()
}

/* ---------------- 假会员服务器（含 AI）+ 假 Soniox ---------------- */

const srv = { balance: 3, open: null, n: 0, loop: [], other: 0 }
const info = () => ({ kind: 'paid', code: 'MC-TEST-TEST-TEST', balance: srv.balance, devices: 1, sessionMs: 2 * HOUR, trialGranted: false })
const sess = (s) => ({ session: s.token, sessionId: s.id, remainingMs: s.remainingMs, charged: 1, balance: srv.balance, exhausted: false, idle: false })
const routes = {
  'POST /v1/trial/start': () => [200, { token: 'mcd_e2e', ...info() }],
  'GET /v1/license/status': () => [200, info()],
  'POST /v1/session/start': () => {
    srv.balance--
    srv.open = { token: `mcs_${++srv.n}`, id: srv.n, remainingMs: 2 * HOUR }
    return [200, sess(srv.open)]
  },
  'POST /v1/session/heartbeat': () => (srv.open ? [200, sess(srv.open)] : [401, { error: { code: 'bad-session', message: 'x' } }]),
  'POST /v1/session/end': () => ((srv.open = null), [200, { balance: srv.balance }]),
  'POST /v1/session/asr-key': () => [200, { key: 'fake-soniox-key', maxMs: HOUR }],
}

const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p.text ?? '').join(''))

/** 会员的 chat/completions：内置工具循环那一问（系统提示里有「## 工具」）第一次回一行字幕工具的调用，拿到结果再答（引结果里第一句的时间）；别的回 ok */
function chat(req, res, body) {
  const j = JSON.parse(body || '{}')
  const sys = (j.messages ?? []).filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n')
  const last = textOf(j.messages?.at(-1)?.content)
  let text = 'ok'
  if (/## 工具/.test(sys)) {
    srv.loop.push(j)
    const t = /\[(\d{1,2}:\d{2})\]/.exec(last)?.[1]
    text = /<result name="class_captions"/.test(last) ? `会员的 AI 读了字幕：对方要你周五之前交第一版设计稿〔${t}〕。` : '我先看一下最近的字幕。\n<tool>{"name":"class_captions","args":{"minutes":10}}</tool>'
  } else srv.other++
  if (!j.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ message: { content: '{"terms":[]}' } }] }))
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const parts = text.match(/[\s\S]{1,6}/g)
  let i = 0
  const tick = () => {
    if (res.destroyed) return
    if (i < parts.length) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`)
      setTimeout(tick, 15)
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
    if (key === 'POST /v1/chat/completions') return chat(req, res, body)
    const [status, out] = routes[key]?.() ?? [404, { error: { code: 'not-found', message: `假服务器没有 ${key}` } }]
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(out))
  })
})
const LINES = ['Please send me the first draft of the design by Friday.', 'It does not need to be final, just the first version.', 'I will get back to you with comments next Monday.']
const wss = new WebSocketServer({ server, path: '/soniox' })
wss.on('connection', (ws) => {
  let n = 0
  let at = 1000
  const started = Date.now()
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return
    if (n < LINES.length && Date.now() - started > 1500 + n * 1800) {
      const words = LINES[n++].split(' ')
      const tokens = words.map((w, k) => ({ text: (k ? ' ' : '') + w, is_final: true, start_ms: at + k * 300, end_ms: at + k * 300 + 250 }))
      at += words.length * 300 + 800
      ws.send(JSON.stringify({ tokens: [...tokens, { text: '<end>', is_final: true }] }))
    } else ws.send(JSON.stringify({ tokens: [] }))
  }, 300)
  ws.on('close', () => clearInterval(timer))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/* ---------------- 临时的画布笔记库、设置目录，假引擎的步骤 ---------------- */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-e2e-'))
const userData = path.join(tmp, 'mc-user-data')
const vault = path.join(tmp, '测试库')
const notesData = path.join(tmp, 'notes-user-data')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(path.join(vault, '.canvas-notes'), { recursive: true })
fs.mkdirSync(notesData, { recursive: true })
const git = (...a) => execFileSync('git', ['-C', vault, ...a], { encoding: 'utf8' })
execFileSync('git', ['init', '-q', '-b', 'main', vault])
git('config', 'user.name', 'Test')
git('config', 'user.email', 'test@example.com')
fs.writeFileSync(path.join(vault, '欢迎.md'), '# 欢迎\n')
fs.writeFileSync(path.join(vault, '临时.md'), '要删的临时文件\n')
// 软件家族的联动「MeetCaption 能写进这个库」打开（连库时用户点过的那一下）
fs.writeFileSync(path.join(vault, '.canvas-notes/联动.json'), JSON.stringify({ 'mc-todo': true, 'mc-write': true }, null, 2) + '\n')
git('add', '-A')
git('commit', '-q', '-m', '样本')

const DUE = '2026-11-28'
const script = path.join(tmp, 'fake-script.json')
fs.writeFileSync(
  script,
  JSON.stringify([
    { say: '刚才讲了什么', steps: [{ tool: 'class_captions', args: { minutes: 5 } }, { say: '刚才对方说周五之前交第一版设计稿{cite}，不要求是最终稿。' }] },
    { say: '记个待办', steps: [{ tool: 'class_todo', args: { text: '周五前交第一版设计稿', due: DUE } }, { say: '记好了，写在上课记录末尾。' }] },
    { say: '清掉临时文件', steps: [{ bash: 'rm -f 临时.md', when: 'omni' }, { say: '好了。' }] },
  ]),
)

const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
fs.writeFileSync(
  path.join(userData, 'settings.json'),
  JSON.stringify({ plan: 'member', memberAsr: 'cloud', uiLang: 'zh', captureMic: false, translate: false, assist: { enabled: false }, onboarding: { done: true, shownAt: 1, demo: true }, migrations, saveDir: path.join(userData, 'documents', '会议字幕'), canvasVault: vault }),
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
    MEETCAPTION_NOTES_DATA: notesData,
    CN_AI_FAKE: '1',
    CN_FAKE_SCRIPT: script,
    CN_FAKE_SAY_MS: '10',
  },
  timeout: 60_000,
})
let failed = null
let main = ''
app.process().stdout?.on('data', (d) => (main += d))
app.process().stderr?.on('data', (d) => (main += d))
try {
  let win = null
  for (let i = 0; i < 100 && !win; i++) {
    win = app.windows().find((p) => p.url().includes('/control/')) ?? null
    if (!win) await sleep(200)
  }
  if (!win) throw new Error('没等到主窗口')
  await win.waitForLoadState('domcontentloaded')
  if (DARK) await win.emulateMedia({ colorScheme: 'dark' })
  await win.setViewportSize({ width: 1240, height: 860 }).catch(() => {})
  const errors = []
  win.on('pageerror', (e) => errors.push(String(e)))
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  const shot = async (name, loc = null) => {
    await sleep(250)
    if (loc) await loc.screenshot({ path: path.join(SHOTS, `${name}${DARK ? '-深' : ''}.png`) })
    else await win.screenshot({ path: path.join(SHOTS, `${name}${DARK ? '-深' : ''}.png`) })
  }
  check(await win.evaluate(() => state.askAgent === true), '主进程带上了画布笔记的 agent（打包好的 agent.mjs 加载成功）')

  // 1. 开始记录：字幕出来，上课记录写进库
  await win.locator('button.home-start').waitFor({ timeout: 30_000 })
  await win.locator('button.home-start').click()
  const lines = win.locator('.tline[data-id]:not(.tline-slide)')
  await until(async () => (await lines.count()) >= 2, 30_000)
  check((await lines.count()) >= 2, `假字幕出来了（${await lines.count()} 段）`)
  const record = await until(() => {
    const dir = path.join(vault, 'MeetCaption/会议记录')
    return fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.endsWith('.md')) : null
  })
  check(Boolean(record), `上课记录写进了库：MeetCaption/会议记录/${record}`)
  const recPath = path.join(vault, 'MeetCaption/会议记录', record)

  // 2. 右栏「问 AI」：默认谁来答是 Claude Code；有记笔记、全能模式两行
  await win.locator('.ask-tab').click()
  const panel = win.locator('.live-answers .ask-body')
  await panel.waitFor({ state: 'visible', timeout: 5000 })
  await until(async () => (await panel.getByTestId('ai-engine').innerText().catch(() => '')).includes('Claude Code'))
  check((await panel.getByTestId('ai-engine').innerText()).includes('Claude Code'), '默认谁来答：本机 Claude Code')
  check((await panel.getByTestId('ai-omni').count()) === 1, '输入框下面有「全能模式」那一行')
  await until(async () => (await panel.getByTestId('ai-note-sw').count()) === 1)
  check((await panel.getByTestId('ai-note-target').innerText()).includes(record.replace(/\.md$/, '').slice(0, 8)), '「记笔记」那一行写着记进这一场的上课记录')
  await shot('01-问AI空的', win.locator('.live-answers'))

  // 3. 引用第一句问「刚才讲了什么」：步骤里读了字幕；回答里的时间点一下，左边那句亮一下
  const first = lines.first()
  await first.hover()
  await first.locator('.ask-line-btn').click()
  const input = panel.locator('textarea')
  /** 答完了（发送键不是「停下」） */
  const idle = () => until(async () => (await panel.locator('.aiin .send[aria-label="停止"]').count()) === 0, 30_000)
  await input.fill('刚才讲了什么')
  await input.press('Enter')
  await until(async () => (await panel.locator('[data-testid=mc-answer] .mc-cite').count()) > 0)
  await idle()
  const ans = panel.locator('[data-testid=mc-answer]').last()
  check((await ans.locator('[data-testid=ai-step]').allInnerTexts()).some((x) => x.includes('读最近 5 分钟的字幕')), '步骤里有「读最近 5 分钟的字幕」（课堂工具 class_captions）')
  check((await ans.innerText()).includes('周五之前交第一版设计稿'), '回答出来了')
  check((await panel.locator('.um-wrap .uq').first().innerText()).includes('Please send me the first draft'), '发出去那条上面是引用的那句字幕')
  await ans.locator('.mc-cite').first().click()
  await sleep(200)
  check((await win.locator('.tline.ask-flash').count()) === 1, '点回答里的时间点：左边那句字幕亮一下')
  check(/字幕 \d+\/\d+ 句/.test(main), '主进程日志里记下了交给 AI 的字幕范围')
  await shot('02-引用一句答完', win.locator('.live-answers'))

  // 4. 「记个待办」：上课记录末尾「问 AI」那一节多一条，一次提交；点撤回回原样
  const commitsBefore = Number(git('rev-list', '--count', 'HEAD').trim())
  await input.fill('记个待办：周五前交第一版设计稿')
  await input.press('Enter')
  await until(async () => (await panel.locator('[data-testid=mc-answer]').last().innerText()).includes('记好了'))
  const md = fs.readFileSync(recPath, 'utf8')
  check(md.includes('\n## 问 AI\n') && md.includes(`- [ ] 周五前交第一版设计稿 📅 ${DUE}`), '上课记录末尾「问 AI」那一节多了这条待办')
  // 答完（回答下面那排出来）才提交完
  await until(async () => (await panel.locator('[data-testid=mc-answer-bar]').last().locator('[data-act=undo]').count()) === 1)
  const log = git('log', '--format=%s', '-3')
  check(/AI：记个待办/.test(log), `这一轮提交了一次（${log.split('\n')[0]}）`)
  check(Number(git('rev-list', '--count', 'HEAD').trim()) > commitsBefore, '库里多了提交')
  const bar = panel.locator('[data-testid=mc-answer-bar]').last()
  check((await bar.locator('[data-act=undo]').count()) === 1, '回答下面那排有「撤回」')
  check((await bar.locator('[data-reply]').count()) >= 1 || (await bar.locator('[data-act=more]').count()) === 1, '回答下面那排右边有快捷回复（还是不懂、换个方式讲）')
  await shot('03-记待办', win.locator('.live-answers'))
  await bar.locator('[data-act=undo]').click()
  await until(() => !fs.readFileSync(recPath, 'utf8').includes('周五前交第一版设计稿'))
  check(!fs.readFileSync(recPath, 'utf8').includes('周五前交第一版设计稿'), '点撤回：待办从上课记录里拿掉了')

  // 5. 打开记笔记问一句：问答照画布笔记记笔记的写法写进上课记录
  await panel.getByTestId('ai-note-main').click()
  await until(async () => (await panel.getByTestId('ai-note-main').getAttribute('aria-checked')) === 'true')
  check((await panel.getByTestId('ai-note-main').getAttribute('aria-checked')) === 'true', '拨开「记笔记」')
  await input.fill('这场会的要点是什么')
  await input.press('Enter')
  await until(() => fs.readFileSync(recPath, 'utf8').includes('### 这场会的要点是什么'))
  const md2 = fs.readFileSync(recPath, 'utf8')
  check(md2.includes('### 这场会的要点是什么') && /> \[!ai\] AI 回答/.test(md2) && md2.includes('canvas-notes://chat?key='), '记笔记开着：问答写进上课记录（### 问题、[!ai] 回答块、链回这段对话）')
  await idle()
  await panel.getByTestId('ai-note-main').click()

  // 6. 全能模式（默认开）下要删文件：两颗按钮，点「不要」，文件还在
  check((await panel.getByTestId('ai-omni').locator('[role=switch]').getAttribute('aria-checked')) === 'true', '全能模式默认开（跟画布笔记）')
  await input.fill('清掉临时文件')
  await input.press('Enter')
  const confirm = panel.locator('[data-part="等你点头"]')
  await confirm.waitFor({ timeout: 20_000 })
  check((await confirm.innerText()).includes('拒绝') && (await confirm.innerText()).includes('允许'), '要删文件：回答下面两颗按钮「拒绝 · 允许…」')
  await shot('04-等你点头', win.locator('.live-answers'))
  await confirm.getByText('拒绝').click()
  await until(async () => !(await panel.locator('[data-part="等你点头"]').count()))
  await until(async () => (await panel.locator('[data-testid=mc-answer]').last().innerText()).includes('好了'))
  check(fs.existsSync(path.join(vault, '临时.md')), '点了「不要」：临时.md 还在')
  check((await panel.locator('[data-testid=mc-answer]').last().innerText()).includes('没点头'), '那一步写着「没点头」')

  await idle()
  // 7. 换成「MeetCaption 会员」：内置工具循环调了字幕工具，答出来带时间点；全能模式灰着
  await panel.getByTestId('ai-engine').click()
  const engMenu = win.getByRole('menu', { name: /AI ?引擎/ })
  await engMenu.waitFor()
  check((await engMenu.innerText()).includes('不扣场次'), '谁来答菜单里本机命令行那几家写着「不扣场次」')
  await shot('07-谁来答菜单', win.locator('.live-answers'))
  await win.getByRole('menu', { name: /AI ?引擎/ }).getByRole('menuitemradio').filter({ hasText: '会员 DeepSeek' }).click()
  // 底行放不下全名时「谁来答」只留标志（悬停看名字）：认模型那一颗
  await until(async () => (await panel.getByTestId('ai-model').innerText()).includes('deepseek'))
  check((await panel.getByTestId('ai-model').innerText()).includes('deepseek-flash'), '谁来答换成了「会员 DeepSeek」（模型 deepseek-flash）')
  check(await panel.getByTestId('ai-omni').locator('[role=switch]').isDisabled(), '会员那一家：全能模式灰着（只有本机命令行能开）')
  await input.fill('刚才对方要我做什么')
  await input.press('Enter')
  await until(async () => (await panel.locator('[data-testid=mc-answer]').last().innerText()).includes('会员的 AI 读了字幕'), 30_000)
  await idle()
  const last = panel.locator('[data-testid=mc-answer]').last()
  check(srv.loop.length >= 2, `内置工具循环问了会员服务器 ${srv.loop.length} 次（先调工具、再答）`)
  check(JSON.stringify(srv.loop[1]?.messages ?? []).includes('Please send me the first draft'), '第二次问时带着字幕工具的结果')
  check((await last.locator('[data-testid=ai-step]').allInnerTexts()).some((x) => x.includes('读最近 10 分钟的字幕')), '步骤里有「读最近 10 分钟的字幕」（同一套课堂工具）')
  check((await last.locator('.mc-cite').count()) === 1, '会员那一家的回答也有能点的时间点')
  check(!(await last.innerText()).includes('<tool>'), '回答里看不到工具调用的写法')
  await shot('05-会员工具循环', win.locator('.live-answers'))

  await idle()
  // 8. 「+」新对话；钟表里切回之前那段
  const n0 = await panel.locator('.um-wrap').count()
  await panel.getByTestId('mc-ask-new').click()
  await until(async () => (await panel.locator('[data-testid=mc-greet]').count()) === 1)
  check((await panel.locator('[data-testid=mc-greet]').count()) === 1, '点「+」：开了一段新对话（空的）')
  await panel.getByTestId('mc-ask-history').click()
  const older = panel.getByTestId('mc-ask-older')
  await older.first().waitFor({ timeout: 5000 })
  await shot('06-对话菜单', win.locator('.live-answers'))
  await older.first().click()
  await until(async () => (await panel.locator('.um-wrap').count()) === n0)
  check((await panel.locator('.um-wrap').count()) === n0, `钟表里点之前那段：切回来了（${n0} 问）`)

  // 9. 对话存在画布笔记的设置目录里，地方是那篇上课记录
  const chats = path.join(notesData, 'ai', 'chats')
  const files = fs.existsSync(chats) ? fs.readdirSync(chats, { recursive: true }).map(String) : []
  const idx = files.find((f) => f.endsWith('index.json'))
  const index = idx ? JSON.parse(fs.readFileSync(path.join(chats, idx), 'utf8')) : {}
  const place = `file:MeetCaption/会议记录/${record}`
  check(Boolean(index[place]), `对话存在画布笔记的设置目录（ai/chats/…/index.json 里有「${place}」）`)
  fs.writeFileSync(path.join(SHOTS, 'handoff.json'), JSON.stringify({ vault, notesData, record: `MeetCaption/会议记录/${record}`, place }, null, 1))

  // 10. 停止：上课记录重写时「问 AI」那一节还在
  await win.locator('button.btn-danger', { hasText: '停止' }).click()
  await until(() => srv.open === null, 15_000)
  await sleep(2500)
  check(fs.readFileSync(recPath, 'utf8').includes('### 这场会的要点是什么'), '停止后上课记录重写了一遍，末尾「问 AI」那一节还在')
  check(errors.length === 0, `主窗口没有报错${errors.length ? `：${errors.join(' | ')}` : ''}`)
} catch (e) {
  failed = e
  console.error(e)
  try {
    const w = app.windows().find((p) => p.url().includes('/control/'))
    if (w) await w.screenshot({ path: path.join(SHOTS, '失败时.png') })
  } catch {}
  fs.writeFileSync(path.join(SHOTS, 'main.log'), main)
} finally {
  await Promise.race([app.close(), sleep(15_000)])
  wss.close()
  server.close()
}
console.log(`\n截图：${SHOTS}\n数据：${tmp}\n${steps.length} 步，${failed ? '有没过的' : '全过'}`)
process.exit(failed ? 1 : 0)
