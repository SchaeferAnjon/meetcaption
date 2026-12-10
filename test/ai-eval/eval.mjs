// MeetCaption AI 测试集：装样本、一题一题跑软件自己的代码、判分。命令行入口是 run.mjs，单测是 test/ai-eval.test.js。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { record } from './engines.mjs'
import { answerJob, askAgentJob, askerJob, askJob, markQuestions } from './paths.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function loadSuite(file = path.join(HERE, 'cases.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const clockMs = (mmss) => {
  const [m, s] = String(mmss).split(':').map(Number)
  return (m * 60 + s) * 1000
}

/**
 * 一份样本 → { name, mode, start, segments, profile, context, materials, dir }。
 * 课堂样本照「教室麦克风没分出学生」那样记：除了我全是「老师」，real 是这句其实是谁说的（判认提问时用）。
 * dir：临时的会议文件夹，课件的每页文字写在 materials/<id>/text.json（和软件存的一样）。
 */
export function loadFixture(suite, name) {
  const f = suite.fixtures[name]
  const rows = fs
    .readFileSync(path.join(HERE, f.file), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
  const start = new Date(f.start).getTime()
  const segments = rows.map((r, i) => {
    const me = r.who === 'me'
    const startedAt = start + r.t * 1000
    const next = rows[i + 1]
    const words = r.text.split(/\s+/).length
    const span = Math.max(1500, words * 380)
    return {
      id: `${name}-${i}`,
      who: me ? 'me' : 'other',
      source: me ? 'mic' : 'system',
      speaker: me ? '我' : f.mode === 'class' ? '老师' : (r.speaker ?? '对方'),
      text: r.text,
      sentences: [{ text: r.text }],
      final: true,
      startedAt,
      endedAt: next ? Math.min(start + next.t * 1000, startedAt + span) : startedAt + span,
      ...(r.who === 'teacher' || r.who === 'student' ? { real: r.who } : {}),
    }
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mc-ai-eval-${name}-`))
  const mats = f.materials ? JSON.parse(fs.readFileSync(path.join(HERE, 'data/materials.json'), 'utf8'))[f.materials] : []
  for (const m of mats) {
    fs.mkdirSync(path.join(dir, 'materials', m.id), { recursive: true })
    fs.writeFileSync(path.join(dir, 'materials', m.id, 'text.json'), JSON.stringify(m.pages))
  }
  return {
    name,
    mode: f.mode,
    start,
    segments: markQuestions(segments, f.mode),
    profile: f.profile ?? '',
    context: f.context ?? '',
    materials: mats.map((m) => ({ id: m.id, name: m.name, kind: 'pdf', pages: m.pages.length, addedAt: start })),
    dir,
  }
}

/* ---------------- 判分 ---------------- */

const has = (text, word) => text.toLowerCase().includes(String(word).toLowerCase())
export const GUESS = /(?:老师|对方)可能在问\s*[:：]/

/** 不靠 AI 的那几道关：must、mustNot、picked、guess、cover。→ 没过的关的说明（空数组是都过了） */
export function gates(c, out) {
  const e = c.expect
  const text = out.full ?? out.text ?? ''
  const fails = []
  for (const group of e.must ?? []) if (!group.some((w) => has(text, w))) fails.push(`缺「${group.join(' / ')}」`)
  for (const w of e.mustNot ?? []) if (has(text, w)) fails.push(`不该有「${w}」`)
  if (e.picked && !has(out.question ?? '', e.picked)) fails.push(`答错了问题（该答含「${e.picked}」的那句）`)
  if (e.guess === true && !GUESS.test(text)) fails.push('没先写「可能在问」')
  if (e.guess === false && GUESS.test(text)) fails.push('听得清也写了「可能在问」')
  if (e.cover && out.cover !== e.cover) fails.push(`覆盖应该是 ${e.cover}，实际是 ${out.cover ?? '没写'}`)
  return fails
}

/** 离线判分：要点的 keys 有一个出现就算讲到。 */
export function keyJudge(c, out) {
  const text = out.full ?? out.text ?? ''
  const hit = (p) => (p.keys ?? []).some((k) => has(text, k))
  return { core: (c.expect.core ?? []).map(hit), nice: (c.expect.nice ?? []).map(hit) }
}

const JUDGE_SYSTEM = [
  '你是阅卷老师。下面是一个实时字幕软件里 AI 给出的回答，和这道题的要点。逐条判断回答有没有讲到每个要点。',
  '- 意思对上就算讲到，不要求原话，中文英文都行；不揪口语、语法、拼写和用词的小错。',
  '- 要点里括号中的例子只是帮你理解，不必都出现。',
  '- 回答说错了（和要点相反）算没讲到。',
  '只输出一行 JSON，不要别的字：{"core":[true,false,...],"nice":[...],"note":"一句话说扣在哪"}，数组长度和要点条数一样。',
].join('\n')

/** AI 判分：judgeLlm 是一个引擎（建议固定用同一个，前后分数才好比）。解析不了就退回 keys 判分并记一笔。 */
export async function aiJudge(c, out, judgeLlm) {
  const core = c.expect.core ?? []
  const nice = c.expect.nice ?? []
  const lines = [
    `这道题：${c.group}`,
    out.question ? `问的是：${out.question}` : '',
    `回答：\n${out.full ?? out.text}`,
    `核心要点：\n${core.map((p, i) => `${i + 1}. ${p.text}`).join('\n') || '（无）'}`,
    `了解即可的要点：\n${nice.map((p, i) => `${i + 1}. ${p.text}`).join('\n') || '（无）'}`,
  ].filter(Boolean)
  const raw = await judgeLlm({ model: 'smart', system: JUDGE_SYSTEM, messages: [{ role: 'user', content: lines.join('\n\n') }], effort: 'none', maxOutputTokens: 400, timeoutMs: 120_000 })
  const m = String(raw).match(/\{[\s\S]*\}/)
  try {
    const j = JSON.parse(m[0])
    const fit = (arr, n) => Array.from({ length: n }, (_, i) => Boolean(arr?.[i]))
    return { core: fit(j.core, core.length), nice: fit(j.nice, nice.length), note: String(j.note ?? '') }
  } catch {
    return { ...keyJudge(c, out), note: `判分的回复解析不了，按关键词判：${String(raw).slice(0, 120)}` }
  }
}

/* ---------------- 跑 ---------------- */

/**
 * 跑一题（只出回答，不判分）。eng：引擎函数。→ { c, out, calls, ms } 或认提问那题的结果行
 */
export async function generate(c, fx, { eng, timeoutMs, askAgent = null } = {}) {
  const now = fx.start + clockMs(c.at)
  if (c.kind === 'asker') return { c, asker: askerJob(fx) }
  const { llm, calls } = record(eng)
  const t0 = performance.now()
  let out
  try {
    // askAgent：{ engine: 'loop' | 'claude', mod }，问 AI 走借画布笔记 agent 的新路（askAgentJob）；不给走以前的 class/ask.js
    out =
      c.kind === 'ask'
        ? askAgent
          ? await askAgentJob(c, fx, now, llm, { dir: fx.dir, engine: askAgent.engine, mod: askAgent.mod, ...(timeoutMs ? { timeoutMs } : {}) })
          : await askJob(c, fx, now, llm, { dir: fx.dir })
        : await answerJob(c, fx, now, llm, timeoutMs ? { timeoutMs } : {})
  } catch (e) {
    out = { question: '', text: '', error: String(e?.message ?? e) }
  }
  out.full = [out.guess ? `${fx.mode === 'class' ? '老师' : '对方'}可能在问：${out.guess}` : '', out.text].filter(Boolean).join('\n')
  return { c, out, calls, ms: Math.round(performance.now() - t0) }
}

/**
 * 判一题 → 一行结果。judge：'keys' 或一个引擎函数。
 * score：关都过了时是核心要点讲到的比例，有关没过是 0；pass：关都过了且核心要点讲到三分之二以上。
 */
export async function score({ c, out, calls, ms, asker }, { judge = 'keys' } = {}) {
  const row = { id: c.id, kind: c.kind, group: c.group, fixture: c.fixture }
  if (asker) {
    const right = asker.filter((x) => x.asker === x.real)
    const s = asker.length ? right.length / asker.length : 0
    const students = asker.filter((x) => x.real === 'student')
    return { ...row, score: s, pass: s >= (c.expect.min ?? 0.8), detail: `${right.length}/${asker.length} 句认对（学生问的 ${students.length} 句，认成学生 ${students.filter((x) => x.asker === 'student').length} 句）`, gates: [], core: [], nice: [] }
  }
  const prompt = calls.map((x) => x.prompt).join('\n')
  const feedMissing = (c.expect.feed ?? []).filter((w) => !prompt.includes(w))
  const g = gates(c, out)
  if (out.error) g.unshift(`出错：${out.error}`)
  if (out.skipped) g.unshift(`没答：${out.skipped}`)
  const none = { core: (c.expect.core ?? []).map(() => false), nice: (c.expect.nice ?? []).map(() => false) }
  const j = !out.full.trim() ? none : judge === 'keys' ? keyJudge(c, out) : await aiJudge(c, out, judge)
  const n = j.core.length
  const ratio = n ? j.core.filter(Boolean).length / n : g.length ? 0 : 1
  return {
    ...row,
    score: g.length ? 0 : ratio,
    pass: !g.length && ratio >= 2 / 3 - 1e-9,
    question: out.question,
    answer: out.full,
    ...(out.cover ? { cover: out.cover } : {}),
    gates: g,
    core: j.core,
    nice: j.nice,
    ...(j.note ? { note: j.note } : {}),
    feed: { want: (c.expect.feed ?? []).length, missing: feedMissing },
    calls: calls.map((x) => ({ model: x.model, firstMs: x.firstMs, ms: x.ms, chars: x.prompt.length })),
    ...(out.timing ? { timing: out.timing } : {}),
    ...(out.seen ? { seen: out.seen } : {}),
    ms,
  }
}

/** 并发跑 n 个 */
async function pool(items, n, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

/**
 * 跑整套（或 only 里的几题）→ 报告 { engine, judge, at, n, pass, score, cases, latency }。
 * 先把题全答完、再判分：判分用的本机 Claude Code 很吃 CPU，和答题一起跑会把首字拖慢好几秒。
 * jobs：同时答几题（量延迟时用 1）；judgeJobs：同时判几题。quiet：不让 ClassAsk 往控制台打 [ask] 那一行。
 */
export async function runSuite({ eng, engineName = 'custom', judge = 'keys', judgeName = 'keys', only = null, jobs = 1, judgeJobs = 3, timeoutMs, quiet = true, onCase = null, askAgent = null } = {}) {
  const suite = loadSuite()
  const cases = suite.cases.filter((c) => !only || only.includes(c.id))
  const fixtures = new Map()
  for (const c of cases) if (!fixtures.has(c.fixture)) fixtures.set(c.fixture, loadFixture(suite, c.fixture))
  const log = console.log
  if (quiet) console.log = (...a) => (String(a[0]).startsWith('[ask]') ? undefined : log(...a))
  try {
    const done = await pool(cases, jobs, (c) => generate(c, fixtures.get(c.fixture), { eng, timeoutMs, askAgent }))
    const rows = await pool(done, judgeJobs, async (d) => {
      const r = await score(d, { judge })
      onCase?.(r)
      return r
    })
    const answers = rows.filter((r) => r.kind === 'answer' && r.timing?.firstToken != null)
    const stat = (xs) => (xs.length ? { median: median(xs), max: Math.max(...xs), n: xs.length } : null)
    return {
      engine: engineName,
      judge: judgeName,
      ...(askAgent ? { askPath: `agent-${askAgent.engine}` } : {}),
      at: new Date().toISOString(),
      n: rows.length,
      pass: rows.filter((r) => r.pass).length,
      score: Number(rows.reduce((a, r) => a + r.score, 0).toFixed(2)),
      latency: answers.length
        ? {
            firstTokenMs: stat(answers.map((r) => r.timing.firstToken)),
            gistMs: stat(answers.map((r) => r.seen?.gist).filter((x) => x != null)),
            firstSentenceMs: stat(answers.map((r) => r.seen?.sentence).filter((x) => x != null)),
            totalMs: stat(answers.map((r) => r.timing.total).filter((x) => x != null)),
          }
        : null,
      cases: rows,
    }
  } finally {
    console.log = log
    for (const fx of fixtures.values()) fs.rmSync(fx.dir, { recursive: true, force: true })
  }
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}
