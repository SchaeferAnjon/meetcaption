// 问 AI 的课堂工具和课堂那段提示词（2026-11-25 方案 B）：两条路共用这一份。
//   - 本机命令行（Claude Code、Codex、Gemini、OpenCode）：画布笔记的 agent 经它的 MCP 服务把这几样交给命令行（src/agent/index.ts 的 extra）；
//   - 内置工具循环（会员、设置里那家 Key）：同一个 MCP 服务、同一个 runAgentTurn，@cn/ai-engines 的 loopEngine 把工具写进系统提示。
// 系统提示 = 画布笔记 agent 的规矩（AI 块、待办写法，src/agent/index.ts 拼）+ 这里的 CLASS_RULES；每条消息开头的【这节课】是 classLead() 出的。
// 不引 electron，单测直接用（test/ask-tools.test.js）。工具的字、提示词不翻：给 AI 的话。
import { clock } from '../prompts.js'
import { askScope, askWords, notesForAsk, pagesForAsk, transcriptForAsk, webForAsk } from './askPrompt.js'
import { promptLang } from '../languages.js'

/** 上课记录末尾 AI 写的那一节（问答、待办都写在这里；MeetCaption 重写上课记录时原样留着，canvas/link.js） */
export const RECORD_TAIL = '问 AI'
/** 一次取字幕最多给多少 token（估算） */
const CAPTIONS_BUDGET = 9000
/** 每条消息开头【这节课】里的字幕最多给多少 token */
const LEAD_BUDGET = 2500
const MIN = 60_000

const str = (d) => ({ type: 'string', description: d })
const hhmm = (ms) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 这一问的课堂上下文（主进程 class/askAgent.js 每问取一次）：
 * { session, segments（整场按时间排好）, live, now, mode, dir, pages（课件每页的字）, notes（实时笔记）, project,
 *   search?(query, signal) → 结果数组（能联网时才有）, todo?(text, due) → 回给 AI 的话（没连库时记进 MeetCaption 的待办）, linked（连了画布笔记库） }
 */
export function clockOf(ctx) {
  return ctx.live ? hhmm : (ms) => clock(ms - ctx.session.startedAt)
}

/** 字幕里写的时间（课上是钟点 14:32，课后是开始后多久 05:12 / 1:05:12）→ 毫秒；认不出是 null */
export function parseWhen(s, ctx) {
  const v = String(s ?? '').trim()
  if (!v) return null
  const base = ctx.session.startedAt
  let m
  if ((m = /^第?\s*(\d{1,3})\s*分钟?$/.exec(v))) return base + Number(m[1]) * MIN
  if (!(m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v))) return null
  const [a, b, c] = [Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null]
  if (!ctx.live) return base + (c == null ? a * 60 + b : a * 3600 + b * 60 + c) * 1000
  const d = new Date(base)
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), a, b, c ?? 0).getTime()
  // 跨过半夜的课：比开始早半天以上的算第二天
  return t < base - 12 * 60 * MIN ? t + 24 * 60 * MIN : t
}

/** 工具表：name、description、inputSchema、label（步骤行那一句） */
export function askToolSpecs({ mode = 'class', linked = false, search = false } = {}) {
  const w = askWords(mode)
  const specs = [
    {
      name: 'class_captions',
      description: `取${w.it}的字幕原文（一行一句：[时间] 说话人：原话）。from、to 是字幕里 [ ] 写的时间（课上是钟点 14:32，下课后是开始后多久 05:12）；minutes 是最近几分钟（默认 10）；query 是要找的词（中英文都行，按词找相关的几句和前后）。整场太长放不下时按时间均匀挑，行间写着省略了几句。`,
      inputSchema: { type: 'object', properties: { from: str('从哪个时间起'), to: str('到哪个时间'), minutes: { type: 'number', description: '最近几分钟' }, query: str('要找的词') } },
      label: (a) => (a.query ? `读字幕里带「${String(a.query).slice(0, 16)}」的几句` : a.from || a.to ? `读 ${a.from ?? '开头'}–${a.to ?? '现在'} 的字幕` : `读最近 ${Number(a.minutes) || 10} 分钟的字幕`),
    },
    {
      name: 'class_notes',
      description: `读${w.notes}（AI 边听边整理的，按小节：标题、要点、公式，还有${w.emphasis}、${w.homework}）。`,
      inputSchema: { type: 'object', properties: {} },
      label: () => `读${w.notes}`,
    },
    {
      name: 'class_slides',
      description: `读${w.deck}（课件 PDF、PPT 每页的字）。page 是第几页（几份课件时写成「2-5」：第 2 份第 5 页）；query 是要找的词，给最相关的几页。都不给列出有哪几份、各几页。`,
      inputSchema: { type: 'object', properties: { page: str('第几页，例如 5 或 2-5'), query: str('要找的词') } },
      label: (a) => (a.page ? `读课件第 ${a.page} 页` : a.query ? `在课件里找「${String(a.query).slice(0, 16)}」` : '看有哪几份课件'),
    },
    {
      name: 'class_todo',
      description: linked
        ? `记一条待办（作业、要做的事）：写进这节课的上课记录末尾「${RECORD_TAIL}」那一节，画布笔记、画布今日的待办里都看得到。due 是 YYYY-MM-DD（没说就不写），time 是 HH:MM（有钟点才写），remind 是提醒：准时（有钟点时默认）、提前30分钟、提前1小时、提前1天、不提醒。用户说「记下来」「加个待办」「提醒我」时用它。`
        : '记一条待办（作业、要做的事）：记进 MeetCaption 这一场的待办（首页「待办」里看得到）。due 是 YYYY-MM-DD（没说就不写）。',
      inputSchema: { type: 'object', properties: { text: str('做什么，一句话'), due: str('YYYY-MM-DD'), ...(linked ? { time: str('HH:MM'), remind: str('准时 / 提前30分钟 / 提前1小时 / 提前1天 / 不提醒') } : {}) }, required: ['text'] },
      label: (a) => `记待办：${String(a.text ?? '').slice(0, 30)}`,
    },
  ]
  if (linked)
    specs.push({
      name: 'class_note_add',
      description: `往这节课的上课记录里写一段（用户说「写进笔记」「记到笔记里」时用）：加在末尾「${RECORD_TAIL}」那一节，title 是这一段的小标题，text 是正文（Markdown）。上课记录的其他部分是 MeetCaption 自动写的，不要用别的工具改它（改了 MeetCaption 就不再更新那一篇）。`,
      inputSchema: { type: 'object', properties: { title: str('小标题'), text: str('正文') }, required: ['text'] },
      label: (a) => `写进上课记录：${String(a.title ?? a.text ?? '').slice(0, 24)}`,
    })
  if (search)
    specs.push({
      name: 'web_search',
      description: '上网搜（课上没讲到、要查最新资料时）：给几条结果（标题、日期、网址、摘要）。',
      inputSchema: { type: 'object', properties: { query: str('搜索词') }, required: ['query'] },
      label: (a) => `上网搜「${String(a.query ?? '').slice(0, 20)}」`,
    })
  return specs
}

/** 跑一个课堂工具 → { text, isError? }。write：连了库时往上课记录末尾那一节写（src/agent 给，算进这一轮的提交） */
export async function runAskTool(name, args, ctx, { signal, write } = {}) {
  const clockTime = clockOf(ctx)
  const a = args ?? {}
  if (name === 'class_captions') {
    const end = ctx.live ? ctx.now : (ctx.session.endedAt ?? ctx.segments.at(-1)?.startedAt ?? ctx.now)
    const from = parseWhen(a.from, ctx)
    const to = parseWhen(a.to, ctx)
    if ((a.from && from == null) || (a.to && to == null)) return { text: `时间没认出来：照字幕里 [ ] 的写法给（例如 ${clockTime(ctx.now)}）`, isError: true }
    const query = typeof a.query === 'string' ? a.query.trim() : ''
    const mins = Number(a.minutes) > 0 ? Math.min(600, Number(a.minutes)) : 10
    const scope = from != null || to != null ? { kind: 'at', from: from ?? ctx.session.startedAt, to: to ?? end, label: `${a.from ?? '开头'} 到 ${a.to ?? '现在'}` } : query ? null : { kind: 'recent', from: end - mins * MIN, to: end, label: `最近 ${mins} 分钟` }
    // 给了时间段（或最近几分钟）就只在那一段里取；只给词时整场找
    const segs = scope ? ctx.segments.filter((x) => x.startedAt >= scope.from && x.startedAt <= scope.to) : ctx.segments
    const tr = transcriptForAsk(segs, { query, clockTime, mode: ctx.mode, scope, budget: CAPTIONS_BUDGET })
    const head = `这一场一共 ${ctx.segments.length} 句${scope ? `，${scope.label}有 ${segs.length} 句` : ''}，给了 ${tr.shown} 句。${tr.note ?? ''}`
    // 编号 #N 每次取都不一样：不让 AI 拿它当依据，依据写时间
    return { text: `${head}\n${tr.text.replace(/^#\d+ /gm, '') || '（这段时间没有字幕）'}` }
  }
  if (name === 'class_notes') {
    const text = notesForAsk(ctx.notes, 8000, ctx.mode)
    return { text: text || '实时笔记还没整理出来（开课几分钟后才有）。' }
  }
  if (name === 'class_slides') {
    const pages = ctx.pages ?? []
    if (!pages.length) return { text: '这一场没有课件。' }
    const multi = new Set(pages.map((p) => p.mat)).size > 1
    if (a.page != null && String(a.page).trim()) {
      const m = /^(?:(\d+)\s*-\s*)?(\d+)$/.exec(String(a.page).trim())
      const p = m && pages.find((x) => x.n === Number(m[2]) && (m[1] ? x.mat === Number(m[1]) : x.mat === 1))
      if (!p) return { text: `没有这一页：${a.page}`, isError: true }
      return { text: `《${p.matName}》第 ${p.n} 页：\n${p.text.slice(0, 4000) || '（这一页没有字，多半是图）'}` }
    }
    if (a.query) {
      const r = pagesForAsk(pages, { query: String(a.query), multi, limit: 5 })
      return { text: r.text || `课件里没找到「${a.query}」。` }
    }
    const mats = [...new Map(pages.map((p) => [p.mat, p])).values()]
    return { text: mats.map((p) => `${multi ? `第 ${p.mat} 份 ` : ''}《${p.matName}》共 ${pages.filter((x) => x.mat === p.mat).length} 页`).join('\n') }
  }
  if (name === 'class_todo') {
    const text = String(a.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) return { text: '待办是空的', isError: true }
    const due = /^\d{4}-\d{2}-\d{2}$/.test(String(a.due ?? '')) ? String(a.due) : null
    if (ctx.linked && write) {
      // 待办的写法照画布笔记（TODO_REMIND_RULE）：有钟点时默认「🔔 准时」，说了提前多久写那个，说不提醒就不写
      const time = due && /^\d{2}:\d{2}$/.test(String(a.time ?? '')) ? String(a.time) : null
      const remind = String(a.remind ?? '').trim()
      const bell = !time || /不提醒|不要提醒/.test(remind) ? '' : ` 🔔 ${/^提前\d+(分钟|小时|天)$|^前一天\d{1,2}:\d{2}$/.test(remind) ? remind : '准时'}`
      const when = due ? ` 📅 ${due}${time ? ` ${time}` : ''}${bell}` : ''
      await write((md) => appendTail(md, `- [ ] ${text}${when}`))
      return { text: `记好了：写进了上课记录末尾「${RECORD_TAIL}」那一节（${text}${due ? `，${due}${time ? ` ${time}` : ''}` : ''}${bell ? `，${bell.trim()}` : ''}）。` }
    }
    if (!ctx.todo) return { text: '这一场记不了待办', isError: true }
    return { text: await ctx.todo(text, due) }
  }
  if (name === 'class_note_add') {
    if (!ctx.linked || !write) return { text: '没连画布笔记的库，写不进笔记', isError: true }
    const body = String(a.text ?? '').trim()
    if (!body) return { text: '正文是空的', isError: true }
    const title = String(a.title ?? '').replace(/\s+/g, ' ').trim()
    await write((md) => appendTail(md, `${title ? `### ${title}\n\n` : ''}${body}`))
    return { text: `写好了：加在上课记录末尾「${RECORD_TAIL}」那一节。` }
  }
  if (name === 'web_search') {
    if (!ctx.search) return { text: '现在的 AI 服务不能联网搜', isError: true }
    const q = String(a.query ?? '').trim()
    if (!q) return { text: '搜索词是空的', isError: true }
    const results = await ctx.search(q, signal)
    return { text: results.length ? webForAsk(results) : `没搜到「${q}」。` }
  }
  return { text: `没有叫 ${name} 的工具`, isError: true }
}

/** 往上课记录末尾那一节加一块（没有这一节就在文末新起）；md 是 null（还没有这篇）时只有这一节 */
export function appendTail(md, block) {
  const text = String(md ?? '').replace(/\s+$/, '')
  const head = `## ${RECORD_TAIL}`
  const has = new RegExp(`(^|\\n)## ${RECORD_TAIL}\\n`).test(text + '\n')
  // 接着上一条待办写的待办：同一个列表，不空行
  const list = has && /^- \[[ x-]\] /.test(block.trim()) && /\n- \[[ x-]\] [^\n]*$/.test(text)
  return `${text ? text + (list ? '\n' : '\n\n') : ''}${has ? '' : `${head}\n\n`}${block.trim()}\n`
}

// 不翻：给 AI 的话
/** 系统提示里课堂那一块（画布笔记 agent 的规矩后面接着它） */
export function classRules(mode = 'class') {
  const w = askWords(mode)
  const teacher = mode === 'class' ? '老师' : mode === 'interview' ? '面试官' : '对方'
  return `## ${w.it}
你在 MeetCaption（会议字幕）里，帮正在${mode === 'class' ? '上课' : mode === 'interview' ? '面试' : '开会'}的用户听懂、记下${w.it}。每条消息开头的【这节课】写着现在几点、${w.it}开了多久、最近几分钟的字幕，用户引用的那句字幕也在里面。
- 字幕是语音识别出来的：「我」是用户自己，「${teacher}」是${mode === 'class' ? '讲课的老师（教室里学生的话有时也记成老师）' : mode === 'interview' ? '面试官' : '会上别的人'}。识别会错词、断句，按上下文理解；一句话听不清、拿不准${teacher}问的是什么时，先说你理解成什么（拿不准就给两种理解），再答。
- 字幕不够（问的是更早的、整节课的、某个时间点的）就用 class_captions 取；课件用 class_slides，实时笔记用 class_notes。别凭空说${w.it}讲过什么。
- 答到${w.it}里的内容，在那句话后面写上字幕的时间作依据，写成〔14:32〕（照字幕 [ ] 里的时间原样抄，一处最多两个），用户点了会回到那句字幕；不是${w.it}里讲的（你自己的知识、网上查的）不写时间，并说明是补充。
- 要记待办用 class_todo，要写进笔记用 class_note_add（没有这一样就是没连画布笔记的库：照实说写不进）。
- 回答简短：先一两句直接回答，再分几点；用户在${mode === 'class' ? '课上' : '会上'}看，少铺垫。公式用 $…$。`
}

/**
 * 每条消息开头的【这节课】：现在几点、开了多久、背景、术语、最近这段（或问的那段时间）的字幕、引用的那句、截图清单。
 * 问的是一段时间（刚才、到现在、几点几分）时那段时间整段给（askScope，2026-11-25 修答非所问的取法），没问时间给最近 10 分钟
 */
export function classLead(ctx, { question, quote = null, lang = 'zh', slides = null }) {
  const clockTime = clockOf(ctx)
  const w = askWords(ctx.mode)
  const end = ctx.live ? ctx.now : (ctx.session.endedAt ?? ctx.segments.at(-1)?.startedAt ?? ctx.now)
  const scope = askScope(question, { now: ctx.now, startedAt: ctx.session.startedAt, endedAt: end, live: ctx.live }) ?? { kind: 'recent', from: end - 10 * MIN, to: end, label: ctx.live ? '最近 10 分钟' : '最后 10 分钟' }
  // 每条消息都带：只给问的那段（放不下按时间均匀挑），整场的、别的时间段 AI 自己用 class_captions 取
  const tr = transcriptForAsk(ctx.segments, { query: [question, quote?.text].filter(Boolean).join(' '), clockTime, mode: ctx.mode, scope, quoteId: quote?.segId ?? null, budget: LEAD_BUDGET })
  const mins = Math.max(0, Math.round((end - ctx.session.startedAt) / MIN))
  const lines = [`【这节课】${ctx.live ? w.running(mins) : w.ended(mins)}${ctx.live ? `现在是 ${hhmm(ctx.now)}。` : ''}${ctx.session.title ? `标题：${ctx.session.title}。` : ''}`]
  if (ctx.project?.context?.trim()) lines.push(`${w.context}：${ctx.project.context.trim().slice(0, 600)}`)
  const terms = [...new Set((ctx.notes?.terms ?? []).map((x) => x?.term).filter(Boolean))]
  if (terms.length) lines.push(`术语：${terms.slice(0, 40).join('、')}`)
  lines.push(`字幕（[时间] 说话人：原话；更早的、别的时间段用 class_captions 取）：\n${tr.note ? `${tr.note}\n` : ''}${tr.text.replace(/^#\d+ /gm, '') || '（还没有识别出字幕）'}`)
  if (slides?.list) lines.push(`${w.in}截的屏幕画面：${slides.list}${slides.attach.length ? '。标着「附图」的附在这条消息后面' : ''}`)
  if (ctx.pages?.length) lines.push(`这一场有课件（${new Set(ctx.pages.map((p) => p.mat)).size} 份），要看用 class_slides。`)
  if (quote?.text) lines.push(`用户引用了这一句字幕（${clockTime(quote.at)}）：「${quote.text}」${quote.sel && quote.sel !== quote.text ? `，选中的是「${quote.sel}」` : ''}`)
  lines.push(`【语言】${promptLang(lang)}回答。`)
  return { text: lines.join('\n\n'), range: tr.range, shown: tr.shown, total: tr.total, scope: scope.label }
}
