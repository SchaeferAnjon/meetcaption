#!/usr/bin/env node
// 量 AI 回答出字有多快：同一批题，两段出（main.js 现在的样子）和一次答完轮流跑，机器忙闲对两边一样。不判分。
//   node test/ai-eval/latency.mjs --engine deepseek [--rounds 2] [--only B1,C3] [--out 文件]
// 每题记：首字、要点那一行写完、第一句能说、答完（都从按键那一刻算，毫秒）。
// 「没流式」：一次请求的首字和答完差不到 50 毫秒，字是一下子到的（机器太忙、进程没抢到 CPU 时会这样），这种结果偏慢、不准。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { engine, record } from './engines.mjs'
import { loadFixture, loadSuite } from './eval.mjs'
import { answerJob } from './paths.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : def
}
const engineName = opt('engine', 'deepseek')
const rounds = Number(opt('rounds', 2))
const only = opt('only')?.split(',') ?? null
const out = opt('out', path.join(HERE, 'results', `latency-${engineName}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.json`))

const suite = loadSuite()
const cases = suite.cases.filter((c) => c.kind === 'answer' && (!only || only.includes(c.id)))
const fixtures = new Map(cases.map((c) => [c.fixture, null]))
for (const k of fixtures.keys()) fixtures.set(k, loadFixture(suite, k))
const base = engine(engineName)
const clockMs = (mmss) => {
  const [m, s] = mmss.split(':').map(Number)
  return (m * 60 + s) * 1000
}

const rows = []
try {
  for (let round = 0; round < rounds; round++) {
    for (const c of cases) {
      // 每一轮换着先跑哪种，免得总是同一种先撞上冷连接
      const order = (round + cases.indexOf(c)) % 2 ? [true, false] : [false, true]
      for (const quick of order) {
        const fx = fixtures.get(c.fixture)
        const { llm, calls } = record(base)
        const r = await answerJob(c, fx, fx.start + clockMs(c.at), llm, { quick })
        const streamed = calls.every((x) => x.ms - x.firstMs >= 50)
        const row = { id: c.id, round, quick, firstToken: r.timing?.firstToken ?? null, gist: r.seen?.gist ?? null, sentence: r.seen?.sentence ?? null, total: r.timing?.total ?? null, streamed, calls: calls.map((x) => ({ model: x.model, firstMs: x.firstMs, ms: x.ms, chars: x.prompt.length })), error: r.error ?? null }
        rows.push(row)
        console.log(`${c.id.padEnd(4)} ${quick ? '两段' : '一次'}  首字 ${row.firstToken}  要点 ${row.gist}  第一句 ${row.sentence}  答完 ${row.total}${streamed ? '' : '  （没流式）'}${row.error ? `  出错：${row.error}` : ''}`)
      }
    }
  }
} finally {
  for (const fx of fixtures.values()) fs.rmSync(fx.dir, { recursive: true, force: true })
}

const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b)
  if (!s.length) return null
  const m = s.length >> 1
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}
const summary = {}
for (const quick of [false, true]) {
  const all = rows.filter((r) => r.quick === quick && !r.error)
  const ok = all.filter((r) => r.streamed)
  const pick = ok.length ? ok : all
  summary[quick ? 'twoStage' : 'oneGo'] = { n: pick.length, notStreamed: all.length - ok.length, firstToken: median(pick.map((r) => r.firstToken)), gist: median(pick.map((r) => r.gist)), sentence: median(pick.map((r) => r.sentence)), total: median(pick.map((r) => r.total)) }
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify({ engine: engineName, at: new Date().toISOString(), rounds, summary, rows }, null, 2))
const line = (k, s) => `${k}：${s.n} 次（另有 ${s.notStreamed} 次没流式不算），中位 首字 ${s.firstToken} 毫秒、要点 ${s.gist}、第一句 ${s.sentence}、答完 ${s.total}`
console.log(`\n${line('一次答完', summary.oneGo)}\n${line('两段出', summary.twoStage)}\n结果：${out}`)
