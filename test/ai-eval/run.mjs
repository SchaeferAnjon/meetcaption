#!/usr/bin/env node
// 跑 MeetCaption AI 测试集，出总分和每题对错。
//   node test/ai-eval/run.mjs --engine deepseek|claude-code|fake [--ask agent] [--judge claude-code|deepseek|keys] [--only A1,B3] [--jobs 1] [--judge-jobs 3] [--out 文件]
// 先把题全答完再判分；--jobs 是同时答几题，量首字延迟时保持 1。
// 默认判分用本机 Claude Code（前后几次都用同一个判分，分数才好比）；--judge keys 是不调 AI 的关键词判分。
// 结果 JSON 默认写到 test/ai-eval/results/<引擎>-<时间>.json。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { engine } from './engines.mjs'
import { runSuite } from './eval.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def = null) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : def
}

const engineName = opt('engine', 'fake')
const judgeName = opt('judge', engineName === 'fake' ? 'keys' : 'claude-code')
const only = opt('only')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null
const jobs = Number(opt('jobs', engineName === 'fake' ? 8 : 1))
const judgeJobs = Number(opt('judge-jobs', 3))
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
const out = opt('out', path.join(HERE, 'results', `${engineName}${opt('ask') === 'agent' ? '-agent' : ''}-${stamp}.json`))

// --ask agent：问 AI 那 14 题走借画布笔记 agent 的新路（2026-11-25 方案 B，agent-path.ts，同一份课堂工具和提示词）：
// claude-code 是本机 Claude Code 带课堂工具，别的引擎走内置工具循环；AI 回答那几题照旧
let askAgent = null
if (opt('ask') === 'agent') {
  const { build } = await import('vite')
  await build({ configFile: path.join(HERE, 'agent.vite.config.mjs'), logLevel: 'warn' })
  askAgent = { engine: engineName === 'claude-code' ? 'claude' : 'loop', mod: await import(path.join(HERE, 'dist/agent-path.mjs')) }
}
const eng = engine(engineName, { settings: opt('settings') ?? undefined })
const judge = judgeName === 'keys' ? 'keys' : engine(judgeName)
const timeoutMs = engineName === 'claude-code' ? 180_000 : undefined

const mark = (r) => (r.pass ? '过  ' : '不过')
const report = await runSuite({
  eng,
  engineName,
  judge,
  judgeName,
  only,
  jobs,
  judgeJobs,
  timeoutMs,
  askAgent,
  onCase: (r) => {
    const core = r.core.length ? ` 核心 ${r.core.filter(Boolean).length}/${r.core.length}` : ''
    const why = r.gates.length ? `  ${r.gates.join('；')}` : r.detail ? `  ${r.detail}` : ''
    const first = r.timing?.firstToken != null ? `  首字 ${(r.timing.firstToken / 1000).toFixed(1)} 秒` : ''
    console.log(`${r.id.padEnd(4)}${mark(r)} ${r.score.toFixed(2)}${core}  ${r.group}${first}${why}`)
  },
})

await askAgent?.mod.closeAgent()
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(report, null, 2))
const sec = (x) => `${(x / 1000).toFixed(1)} 秒`
const lat = report.latency
const latLine = lat
  ? `\nAI 回答（${lat.firstTokenMs.n} 题，中位 / 最慢）：首字 ${sec(lat.firstTokenMs.median)} / ${sec(lat.firstTokenMs.max)}` +
    (lat.gistMs ? `，要点出来 ${sec(lat.gistMs.median)} / ${sec(lat.gistMs.max)}` : '') +
    (lat.firstSentenceMs ? `，第一句能说 ${sec(lat.firstSentenceMs.median)} / ${sec(lat.firstSentenceMs.max)}` : '') +
    (lat.totalMs ? `，答完 ${sec(lat.totalMs.median)} / ${sec(lat.totalMs.max)}` : '')
  : ''
console.log(`\n${engineName}（判分 ${judgeName}）：${report.pass}/${report.n} 题过，总分 ${report.score}/${report.n}${latLine}`)
console.log(`结果：${out}`)
