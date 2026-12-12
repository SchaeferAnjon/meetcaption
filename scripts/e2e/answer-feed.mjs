// 端到端：AI 回答的喂料（2026-11-25）。真点按钮走一遍：
//   面试：对方话说一半就停了 → 点「让 AI 回答」→ 回答卡和答题框先写「对方可能在问：……」，再是要点和回答；回答是两段出的（先 fast 再 answer）。
//   网课：老师问了一个问题、紧接着同学问了一句 → 同学那句标「同学提问」；点「让 AI 回答」答的是老师那句；点同学那句照样能答，提示词里写的是同学问老师。
// 用 playwright 的 _electron 从源码启动，测试模式 E2E=1：窗口不上屏、不抢焦点，设置和会议库都在临时目录。
// 会员服务器（含 AI 的 /v1/chat/completions）和 Soniox 都是这个脚本在本机起的假服务：识别出什么字由脚本说了算，AI 回什么也由脚本定（看的是界面怎么摆、请求怎么发，答得好不好看 test/ai-eval）。
// 用法（apps/meetcaption 下）：node scripts/e2e/answer-feed.mjs [截图文件夹]；退出码 0 = 全过。E2E_DARK=1 截深色。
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
const SHOTS = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mc-answer-shots-')))
fs.mkdirSync(SHOTS, { recursive: true })
const HOUR = 3600_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await fn()) return true
  return Boolean(await fn())
}
const steps = []
const check = (ok, what) => {
  steps.push(`${ok ? '通过' : '没过'}：${what}`)
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) throw new Error(what)
}

/* ---------------- 假会员服务器（含 AI）+ 假 Soniox ---------------- */

const srv = { balance: 5, open: null, n: 0, chats: [] }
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

// AI 回什么：两段出的第一段（max_tokens 140）先写「可能在问」（没听清时）、要点和一句；第二段接着补一句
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
    if (key === 'POST /v1/chat/completions') {
      const b = JSON.parse(body)
      srv.chats.push(b)
      const text = reply(b)
      if (!b.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      // 一点一点吐，和真的流式一样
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
// Soniox：每秒回一条空结果；say(text) 让开着的连接都回一句定稿的话
const wss = new WebSocketServer({ server, path: '/soniox' })
const conns = new Set()
let clock = 0
wss.on('connection', (ws) => {
  conns.add(ws)
  const timer = setInterval(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ tokens: [] })), 1000)
  ws.on('close', () => (conns.delete(ws), clearInterval(timer)))
})
const say = (text) => {
  const words = text.split(' ')
  const tokens = words.map((w, i) => ({ text: (i ? ' ' : '') + w, is_final: true, start_ms: clock + i * 300, end_ms: clock + i * 300 + 250 }))
  clock += words.length * 300 + 1500
  for (const ws of conns) if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ tokens: [...tokens, { text: '<end>', is_final: true }] }))
}
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/* ---------------- 启动应用 ---------------- */

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-answer-e2e-'))
const migrations = { projects: true, translateOn: true, volcSeed: true, localAsr: true, providers: true, plan: true, uiLang: true }
fs.writeFileSync(
  path.join(userData, 'settings.json'),
  JSON.stringify({ plan: 'member', memberAsr: 'cloud', uiLang: 'zh', captureMic: false, translate: false, assist: { enabled: true, auto: true, withScreen: false }, onboarding: { done: true, shownAt: 1, demo: true }, migrations, saveDir: path.join(userData, 'documents', '会议字幕') }),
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
    MEETCAPTION_NO_EXTERNAL: '1',
    MEETCAPTION_NO_NOTIFY: '1',
  },
  timeout: 60_000,
})
let failed = null
try {
  const find = async (part) => {
    for (let i = 0; i < 150; i++) {
      const w = app.windows().find((p) => p.url().includes(part))
      if (w) return w
      await sleep(200)
    }
    throw new Error(`没等到窗口 ${part}`)
  }
  const win = await find('/control/')
  await win.waitForLoadState('domcontentloaded')
  if (process.env.E2E_DARK) await win.emulateMedia({ colorScheme: 'dark' })
  await win.setViewportSize({ width: 1180, height: 760 }).catch(() => {})
  const shot = async (page, name) => {
    const f = path.join(SHOTS, `${name}.png`)
    await page.screenshot({ path: f })
    return f
  }
  const askBtn = win.locator('button:visible', { hasText: '让 AI 回答' }).first()
  const stopBtn = win.locator('button.btn-danger', { hasText: '停止' })
  const lastChats = (n) => srv.chats.filter((b) => /实时答题助手/.test(b.messages?.[0]?.content ?? '')).slice(-n)
  const userOf = (b) => b.messages.at(-1).content

  /* 1. 面试：话说一半 */
  await win.locator('button.home-start').waitFor({ timeout: 30_000 })
  await win.evaluate(() => window.app.start({ mode: 'interview' }))
  check(await until(() => conns.size === 1), '开始面试，云识别连上了（假 Soniox）')
  await stopBtn.waitFor({ timeout: 20_000 })
  say('Tell me a bit about yourself and what you have been working on recently?')
  check(await until(async () => (await win.locator('article.answer').count()) >= 1), '对方问「介绍一下自己」：面试自动回答出了一张卡')
  await until(async () => (await win.locator('article.answer:not(.is-streaming)').count()) >= 1, 10_000)
  say('Nice, Kafka, okay. And why you leave, uh, the last, the')
  check(await until(async () => (await win.getByText('why you leave', { exact: false }).count()) >= 1), '字幕里出了话说一半的那句')
  await sleep(800)
  const before = srv.chats.length
  await askBtn.click()
  const guess = win.locator('article.answer .answer-guess').first()
  check(await until(async () => (await guess.isVisible()) && /你为什么离开上一家公司/.test(await guess.innerText())), '点「让 AI 回答」：回答卡先写「对方可能在问：你为什么离开上一家公司」')
  check((await guess.locator('.answer-guess-head').innerText()).trim() === '对方可能在问：', '前面写的是「对方可能在问：」（面试）')
  check(await until(async () => /I want to work on infrastructure at a bigger scale\./.test(await win.locator('article.answer').first().innerText())), '第二段接在第一段后面：卡上有补全的那句')
  const card = await win.locator('article.answer').first().innerText()
  check(!/对方可能在问/.test(card.split('\n').slice(2).join('\n').replace(/^.*对方可能在问.*$/m, '')) && /想做更大规模的基础设施/.test(card), `卡上：提问、可能在问、要点、回答各一处，「可能在问」没混进回答（${card.replace(/\n/g, ' / ')}）`)
  const pair = srv.chats.slice(before).filter((b) => /实时答题助手/.test(b.messages?.[0]?.content ?? ''))
  check(pair.length === 2 && pair[0].max_tokens === 140 && /你只写接着往下说的/.test(pair[1].messages[0].content), `两段出：先发一个 140 字以内的短请求，再发补全的请求（${pair.map((b) => b.max_tokens).join('、')}）`)
  check(/没听清问题[\s\S]*why you leave/.test(userOf(pair[0])) && !/Tell me a bit about yourself and what you have been working on recently\?$/.test(userOf(pair[0]).split('\n').at(-2) ?? ''), '问的是话说一半那句（标「没听清」），不是前面已经答过的「介绍一下自己」')
  await shot(win, '1-面试-可能在问')
  const ans = await find('/answer/')
  if (process.env.E2E_DARK) await ans.emulateMedia({ colorScheme: 'dark' })
  const aGuess = ans.locator('.card.latest .guess')
  check(await until(async () => /你为什么离开上一家公司/.test(await aGuess.innerText())), '答题框最新一张也先写「对方可能在问：你为什么离开上一家公司」')
  await shot(ans, '2-答题框-可能在问')
  await stopBtn.click()
  check(await until(() => srv.open === null, 20_000), '点停止：这一场结束了')

  /* 2. 网课：老师问、同学紧接着问 */
  await win.locator('#sidebar [data-nav="home"]').click()
  await win.locator('button.home-start').waitFor({ timeout: 20_000 })
  await win.evaluate(() => window.app.start({ mode: 'class', classSource: 'system' }))
  check(await until(() => conns.size >= 1), '开始上网课，云识别连上了')
  await stopBtn.waitFor({ timeout: 20_000 })
  const teacherQ = 'Okay, so thinking about what we just derived on the board, why does the learning rate have to shrink over time? Take a minute.'
  const studentQ = 'Sorry, is this going to be on the midterm?'
  say(teacherQ)
  await until(async () => (await win.getByText('learning rate have to shrink', { exact: false }).count()) >= 1)
  say(studentQ)
  const line = (text) => win.locator('.tline', { hasText: text }).last()
  check(await until(async () => (await line('going to be on the midterm').locator('.tline-q').count()) === 1), '同学那句也标了提问（能点）')
  check((await line('going to be on the midterm').locator('.tline-q').innerText()).trim() === '同学提问', '同学那句的标签写「同学提问」')
  check((await line('learning rate have to shrink').locator('.tline-q').innerText()).trim() === '提问', '老师那句的标签还是「提问」')
  check((await line('going to be on the midterm').locator('.tline-who').innerText()).trim() === '同学', '同学那句的说话人写「同学」，不写「老师」')
  check((await line('learning rate have to shrink').locator('.tline-who').innerText()).trim() === '老师', '老师那句的说话人还是「老师」')
  check(lastChats(1).length === 0 || !lastChats(1).some((b) => /midterm/.test(userOf(b))), '课上同学的提问没有自动去答')
  await shot(win, '3-网课-同学提问标签')
  const n0 = srv.chats.length
  await askBtn.click()
  check(await until(() => srv.chats.slice(n0).some((b) => /实时答题助手/.test(b.messages[0].content))), '点「让 AI 回答」：发了答题请求')
  const hot = srv.chats.slice(n0).find((b) => /实时答题助手/.test(b.messages[0].content))
  check(/对方的问题：[^\n]*learning rate have to shrink/.test(userOf(hot)) && /老师刚问了一个问题/.test(hot.messages[0].content), '快捷键答的是老师那句，不是后面同学问的')
  await until(async () => (await win.locator('article.answer:not(.is-streaming)').count()) >= 1, 10_000)
  // 答题框的「问：」只放问的那一句：老师问完又补了句「Take a minute.」，问句是前面那句（以前放最后一句，写成「问：Take a minute.」）
  const qLines = () => ans.locator('.card .q-src').allInnerTexts()
  check(await until(async () => (await qLines()).some((x) => /learning rate have to shrink over time\?$/.test(x.trim()))), `答题框「问：」写老师问的那句，不是后面补的「Take a minute.」（${JSON.stringify(await qLines())}）`)
  const n1 = srv.chats.length
  await line('going to be on the midterm').click()
  check(await until(() => srv.chats.slice(n1).some((b) => /一位同学刚问了老师/.test(b.messages[0].content))), '点同学那句：照样答，提示词写的是「一位同学刚问了老师一个问题」')
  const stu = srv.chats.slice(n1).find((b) => /一位同学刚问了老师/.test(b.messages[0].content))
  check(/同学问老师的问题：Sorry, is this going to be on the midterm\?/.test(userOf(stu)), '问题写成「同学问老师的问题：…」')
  check(!/learning rate/.test(userOf(stu).split('同学问老师的问题：')[1] ?? ''), '点同学那句：问题里不带前面老师的话')
  check(await until(async () => /学习率变小是为了收敛/.test(await win.locator('.qbox').first().innerText())), '那句下面展开了回答')
  const clickCard = win.locator('article.answer', { has: win.locator('.answer-q', { hasText: '点选' }) }).first()
  check(await until(async () => (await clickCard.count()) === 1), '右栏有一张「点选」的回答卡')
  const cardQ = (await clickCard.locator('.answer-q-text').innerText()).trim()
  check(cardQ.startsWith('Sorry, is this going to be on the midterm') && !/learning rate/.test(cardQ), `「点选」那张卡开头就是同学问的那句（${cardQ}）`)
  await sleep(600)
  await shot(win, '4-网课-点同学那句')
  await stopBtn.click()
  await until(() => srv.open === null, 20_000)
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
