// 跑分用的 AI 引擎。每个引擎是 (opts) => Promise<string>，opts 和软件里 llm() 收的一样（model、system、messages、onDelta…）。
// fake：离线假引擎（单测用）。deepseek：读 MeetCaption 自己的设置文件（自带 DeepSeek Key 时），走软件的 complete()，Key 不打印、不落盘。
// claude-code：本机 Claude Code，走软件的 MEETCAPTION_LLM=claude-code 那条路（llm/claudeCode.js）。
// 会员没接：会员的凭据是开一场才发的场次票，跑分会扣真实账号的场次。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULTS, merge } from '../../src/main/defaults.js'
import { complete } from '../../src/main/llm/index.js'

export const SETTINGS_FILE = path.join(os.homedir(), 'Library/Application Support/会议字幕/settings.json')

/** 假引擎：问 AI 的提示词回一段格式对的空答，AI 回答回一行要点。reply(opts) 可以换成自己的。 */
export function fakeEngine(reply = null) {
  return async (o) => {
    const text = reply?.(o) ?? (/覆盖/.test(o.system ?? '') ? '覆盖：讲过\n要点：假回答\n- 假的一条\n依据：无\n接着问：无' : '要点：假回答\n这是假的回答。')
    o.onDelta?.(text)
    return text
  }
}

function deepseekEngine(file = SETTINGS_FILE) {
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error(`读不到 MeetCaption 的设置文件 ${file}：${e.message}`)
  }
  const s = merge(DEFAULTS, raw)
  if (s.llmProvider !== 'deepseek' || !s.llmKeys?.deepseek) throw new Error('MeetCaption 设置里 AI 服务不是 DeepSeek，或者没填 DeepSeek 的 Key')
  return (o) => complete(s, null, o)
}

// 本机 Claude Code 的子进程不该继承这一层 Claude Code 的会话变量和别的 Key（CLAUDE_CONFIG_DIR 留着，用的是本机登录）
function cleanClaudeEnv() {
  for (const k of Object.keys(process.env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || /^CLAUDE_API_KEY_\d$/.test(k) || k === 'CN_TEST_ANTHROPIC_API_KEY' || k === 'ANTHROPIC_API_KEY') delete process.env[k]
  }
}

function claudeCodeEngine() {
  cleanClaudeEnv()
  process.env.MEETCAPTION_LLM = 'claude-code'
  return (o) => complete(DEFAULTS, null, o)
}

/** 按名字拿引擎：(opts) => Promise<string> */
export function engine(name, { settings = SETTINGS_FILE, reply = null } = {}) {
  const base = name === 'fake' ? fakeEngine(reply) : name === 'deepseek' ? deepseekEngine(settings) : name === 'claude-code' ? claudeCodeEngine() : null
  if (!base) throw new Error(`不认识的引擎：${name}（fake、deepseek、claude-code）`)
  return base
}

/** 外面包一层，记下每次调用：提示词全文（查「喂料」）、用的哪个模型、首字和总耗时。一题一个。→ { llm, calls } */
export function record(base) {
  const calls = []
  const llm = async (o) => {
    const t0 = performance.now()
    const call = { model: o.model, prompt: promptText(o), firstMs: null, ms: null }
    calls.push(call)
    const onDelta = (full) => {
      if (call.firstMs == null && full) call.firstMs = Math.round(performance.now() - t0)
      o.onDelta?.(full)
    }
    try {
      return await base({ ...o, onDelta })
    } finally {
      call.ms = Math.round(performance.now() - t0)
    }
  }
  return { llm, calls }
}

const partText = (c) => (typeof c === 'string' ? c : (c ?? []).filter((p) => p.type === 'text').map((p) => p.text).join('\n'))
const promptText = (o) => [o.system ?? '', ...(o.messages ?? []).map((m) => partText(m.content))].join('\n\n')
