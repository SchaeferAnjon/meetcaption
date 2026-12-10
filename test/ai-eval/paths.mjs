// 测试集怎么走软件自己的代码：问 AI 走 class/ask.js 的 ClassAsk，AI 回答走答题助手 Assistant（和 main.js 一样开两段出），
// 认提问是谁问的走 assist/feed.js。哪条线改了入口，就改这个文件里对应的那一个函数，别的不用动。
//
// answerInput 照 engine.js 的 #update（标提问、#markAsker）、#maybeAsk / askLast / askSegment / #ask 组一次答题输入（引擎里是私有方法，这里照抄一份，改引擎时一起改）。
// 开发版 e507f01f 的基线就是用那时的抄法跑的（快捷键 pickLastQuestion、只给最近 15 分钟字幕、一次答完）。
import { Assistant } from '../../src/main/assist/assistant.js'
import { askerOf, pickQuestion, speakersSplit } from '../../src/main/assist/feed.js'
import { isCutOff, isQuestion } from '../../src/main/assist/question.js'
import { ClassAsk } from '../../src/main/class/ask.js'
import { materialPages } from '../../src/main/class/materials.js'
import { questionRun } from '../../src/main/speaker.js'

const endedAt = (x) => x.endedAt

/** 引擎定稿时给对方的段落标「提问」（isQuestion，或者前一段话没说完、连起来是提问），课上再标是老师还是同学问的。 */
export function markQuestions(segments, mode) {
  const out = []
  const split = mode === 'class' && speakersSplit(segments)
  for (const seg of segments) {
    let s = seg
    if (seg.who === 'other') {
      const run = questionRun([...out, seg], seg, { maxSegs: 2, endedAt, now: seg.startedAt })
      const cont = run.length === 2 && isCutOff(run[0].text) && isQuestion(`${run[0].text} ${run[1].text}`)
      if (isQuestion(seg.text) || cont) {
        s = { ...seg, question: true }
        const prev = out.findLast((x) => x.who === 'other')
        const who = askerOf(s, { mode, split, prev })
        if (who) s = { ...s, asker: who.asker, askerBy: who.by }
      }
    }
    out.push(s)
  }
  return out
}

/**
 * 一题 AI 回答交给答题助手的输入。→ { input } | { skipped: '原因' }（自动答题没触发、快捷键没找到话）
 * fx：装好的样本（segments 已按时间排、已标提问），now：按键那一刻，c.input：{ reason, seg }
 */
export function answerInput(c, fx, now) {
  const segs = fx.segments.filter((s) => s.startedAt <= now)
  const finals = segs.filter((s) => s.final && s.text)
  const reason = c.input.reason
  let run
  let q = {}
  if (reason === 'hotkey') {
    q = pickQuestion(segs, { now, mode: fx.mode })
    if (!q) return { skipped: '最近 90 秒没有对方说的话' }
    const seg = segs.find((s) => s.id === q.segId)
    run = q.matched && seg ? questionRun(segs, seg, { now, endedAt }) : [{ id: q.segId, text: q.text }]
  } else {
    const seg = fx.segments[c.input.seg]
    if (!seg || seg.startedAt > now) throw new Error(`${c.id}：第 ${c.input.seg} 段在 ${c.at} 还没出现`)
    if (reason === 'auto' && (!seg.question || seg.asker === 'student')) return { skipped: '这一段没被认成要自动答的提问' }
    run = questionRun(finals, seg, { now, endedAt })
  }
  const ids = new Set(run.map((x) => x.id))
  const question = run.map((x) => x.text.trim()).join(' ')
  const lead = run.length > 1 && !isCutOff(run.at(-2).text) ? run.slice(0, -1).map((x) => x.text.trim()).join(' ') : ''
  const last = fx.segments.find((s) => s.id === run.at(-1).id)
  return {
    input: {
      question,
      lead,
      segments: finals.filter((x) => !ids.has(x.id)),
      now,
      startedAt: fx.start,
      pages: materialPages({ materials: fx.materials }, fx.dir),
      history: { asks: [], answers: [] },
      context: fx.context ?? '',
      profile: fx.profile ?? '',
      keywords: [],
      notes: null,
      matched: q.matched ?? true,
      unclear: Boolean(q.unclear),
      asker: q.asker ?? last?.asker ?? null,
      askerBy: q.askerBy ?? last?.askerBy ?? null,
      withScreen: false,
      answerLang: 'auto',
      source: 'en',
      noteLang: 'zh',
      mode: fx.mode,
      reason,
      segIds: [...ids],
    },
  }
}

// 答题卡上什么时候能看到东西：要点那一行写完（gist）、正文第一句写完（sentence），都从按键那一刻算
const GIST_DONE = /^\s*要点[:：][^\n]*\S\n/
const FIRST_SENTENCE = /^\s*要点[:：][^\n]*\n+[^\n]*?[.!?。！？](?:\s|$)/

/** AI 回答跑一题 → { question, text, guess, error, timing, seen: { gist, sentence }, skipped }。quick：两段出（main.js 开着） */
export async function answerJob(c, fx, now, llm, { timeoutMs = 25_000, quick = true } = {}) {
  const r = answerInput(c, fx, now)
  if (r.skipped) return { skipped: r.skipped, question: '', text: '' }
  const assistant = new Assistant({ complete: llm, timeoutMs, quick })
  const t0 = performance.now()
  const seen = { gist: null, sentence: null }
  assistant.on('answer', (a) => {
    const shown = a.text ?? ''
    if (seen.gist == null && GIST_DONE.test(shown)) seen.gist = Math.round(performance.now() - t0)
    if (seen.sentence == null && (FIRST_SENTENCE.test(shown) || (a.done && shown))) seen.sentence = Math.round(performance.now() - t0)
  })
  const a = await assistant.ask(r.input)
  return { question: a.question, text: a.text, guess: a.guess ?? null, error: a.error, warning: a.warning, timing: a.timing, seen }
}

/** 问 AI 跑一题：ClassAsk 当这一场正在上，now 是发问那一刻。→ { question, text, cover, error } */
export async function askJob(c, fx, now, llm, { dir }) {
  const segs = fx.segments.filter((s) => s.startedAt <= now)
  const session = { id: 'eval', mode: fx.mode, startedAt: fx.start, segments: segs, liveNotes: null, materials: fx.materials, slides: [], asks: [] }
  const store = { load: () => session, dir: () => dir, mutate: (_id, fn) => fn(session) }
  const ask = new ClassAsk({ store, llm, aiStatus: () => ({ ready: true }), source: () => ({ session, segments: segs }), now: () => now })
  const done = new Promise((resolve) => ask.on('update', (u) => u.status !== 'streaming' && resolve(u)))
  const quote = c.input.quote != null ? { segId: fx.segments[c.input.quote].id } : null
  const r = await ask.ask({ sessionId: 'eval', question: c.input.question, quote })
  if (!r.ok) return { question: c.input.question, text: '', error: r.error }
  const u = await done
  const cover = u.cover?.kind ?? null
  const word = { full: '讲过', partial: '提了一句', none: '没讲到' }[cover]
  const text = [word ? `覆盖：${word}` : '', u.gist ? `要点：${u.gist}` : '', ...(u.points ?? []).map((p) => `- ${p.text ?? p.tex}`)].filter(Boolean).join('\n')
  return { question: c.input.question, text, cover, error: u.error ?? null }
}

/** 整节课被标成提问的段落，各判成老师还是学生问的（markQuestions 标的）。→ [{ id, real, asker }] */
export function askerJob(fx) {
  return fx.segments.filter((s) => s.question).map((s) => ({ id: s.id, real: s.real, asker: s.asker ?? 'teacher' }))
}

/**
 * 问 AI 的新路跑一题（2026-11-25 方案 B，借画布笔记 agent 的那一套）：和软件同一份课堂工具和提示词（agent-path.ts，先打包成 dist/agent-path.mjs）。
 * engine：'loop'（内置工具循环，问模型用 llm）| 'claude'（本机 Claude Code，课堂工具经本机 MCP）。
 * 新路的回答是自由文字，没有「覆盖：」那一行：「没讲到」「没提」这类说法认成 none，别的认成 full（A12 那道关用）。
 * → { question, text, cover, tools, error }
 */
export async function askAgentJob(c, fx, now, llm, { dir, engine, mod, timeoutMs }) {
  const segs = fx.segments.filter((s) => s.startedAt <= now)
  const session = { id: 'eval', mode: fx.mode, startedAt: fx.start, segments: segs, liveNotes: null, materials: fx.materials, slides: [], asks: [] }
  const ctx = { session, segments: segs, live: true, now, mode: fx.mode, dir, pages: materialPages(session, dir), notes: null, project: null, linked: false }
  const seg = c.input.quote != null ? fx.segments[c.input.quote] : null
  const quote = seg ? { segId: seg.id, at: seg.startedAt, text: seg.text } : null
  const chat = (o) => llm({ ...o, model: o.model || 'answer', effort: 'none', maxOutputTokens: 2400, timeoutMs: 120_000 })
  const r = await mod.agentAsk({ engine, chat, ctx, question: c.input.question, quote, ...(timeoutMs ? { timeoutMs } : {}) })
  const cover = /(?:没|未)(?:有)?(?:讲|提|说|谈|讲到|提到|说到)|没讲过|并没有|没有涉及|没有讲/.test(r.text) ? 'none' : 'full'
  return { question: c.input.question, text: r.text, cover, tools: r.tools, error: null }
}
