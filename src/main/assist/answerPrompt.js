// 实时答题的 prompt。输出要短：第一行要点（用这一场「翻译成」的语言，一眼看懂），后面 2 到 4 句能直接说出口的回答（默认跟提问的语言），
// 回答里每句前面带一个【标签】（同样用「翻译成」的语言，答题卡上扫一眼就是整段的提纲；回答和翻成的语言相同时不要标签）。
import { detectLang, promptLang } from '../languages.js'
import { answerHistory, answerPages, answerTranscript } from './feed.js'

const LATIN_GUESS = ['en', 'de', 'fr', 'es', 'it', 'pt'] // detectLang 数虚词认得的几种

/**
 * 回答用哪种语言。设了就用设的；「跟随提问」时由代码先判提问的语言，写死在 prompt 里
 * （让模型自己判，资料是中文、翻译成德语日语时常答成中文或德语）。判不准（Why? 这种太短的）返回 null，还是让模型跟着提问答。
 * source：这一场对方说的语言。
 */
export function answerLanguage(question, answerLang = 'auto', source = null) {
  if (answerLang && answerLang !== 'auto') return answerLang
  const q = String(question ?? '')
  const src = source && source !== 'auto' ? source : null
  const d = detectLang(q)
  // 你用过 Kubernetes 吗：汉字比英文词多就是中文
  const han = (q.match(/\p{Script=Han}/gu) ?? []).length
  if (d !== 'ja' && d !== 'ko' && han && han >= (q.match(/\p{Script=Latin}+/gu) ?? []).length) return 'zh'
  // 对方说的是荷兰语、瑞典语这类拉丁字母的语言时，数虚词判出来的法语英语不可信（语言自己的名字是拉丁字母就算）
  const latinSrc = src && !LATIN_GUESS.includes(src) && /^\p{Script=Latin}/u.test(new Intl.DisplayNames([src], { type: 'language' }).of(src))
  return d && !(latinSrc && LATIN_GUESS.includes(d)) ? d : null
}

const langName = (lang) => (lang ? promptLang(lang) : '和提问相同的语言')

// 标签的长度：汉字、假名按字数，其他语言按词数
const TAG_LIMIT = (lang) => (['zh', 'zh-Hant', 'ja'].includes(lang) ? '10 个字以内' : '4 个词以内')

/** 要不要写标签：回答用的语言和翻成的语言一样就不要（标签是给看不懂回答的人看的）；回答语言还没定（null）时问模型自己判。 */
export const wantsHints = (answerLang, noteLang) => !answerLang || answerLang !== noteLang

const PROFILE_MAX = 4000
// 最近的对话给多一点：课上老师问的常常是十几分钟前讲的内容（只给 12 句时只能答出「没有问题」这种空话）
const TRANSCRIPT_LINES = 60
const TRANSCRIPT_CHARS = 8000
const NOTES_CHARS = 3000

// 第一句说清处境：面试官问我 / 开会时有人问我 / 课上老师问我
const SCENE = {
  interview: '我正在面试，面试官刚问了我一个问题。',
  meeting: '我正在开会，会上有人刚问了我一个问题。',
  class: '我正在上课，老师刚问了一个问题。',
  student: '我正在上课，一位同学刚问了老师一个问题（不是问我）。',
}

/** 没听清时第一行写谁「可能在问」：课上是老师，开会、面试是对方 */
export const guessWho = (mode) => (mode === 'class' ? '老师' : '对方')

// 同学问老师的：帮我弄懂答案，不是替我答老师
const STUDENT_RULES = [
  '- 这是同学问老师的，不是问我：用课上刚讲的内容和例子讲清这个问题的答案（老师多半会怎么答），术语和老师的说法保持一致；不要写成我要回答老师的话，也不要给「可以问」的问题。',
]

// 课堂上老师问的多半是「有没有问题」「听懂了吗」这种开放的邀请，答「没有问题」没有用
const CLASS_RULES = [
  '- 老师问的是「有没有问题」「听懂了吗」「有什么想法」这类开放的邀请时，不要答「没有问题」或「我懂了」：围绕刚讲的内容，给我一个具体、有价值、能直接问出口的问题（比如追问一个关键概念的条件、例外、和前面内容的联系，或者举例确认理解）。第一行写「要点：可以问」加问题的大意。',
  '- 老师问的是内容问题：用课上刚讲的内容和例子回答，术语和老师的说法保持一致。',
]

// 会上问我的多半是进度、结果和看法：只有我知道的事不能替我答，对话里没出现过的方案和原因不能编（编出来当场说出口比不说更糟）
const MEETING_RULES = (hints) => [
  `- 会上问我做没做过、查没查过、结果怎样、进度到哪、什么时候能好、我的代码或脚本具体怎么做的、我哪天几点有空：这些只有我知道。绝不替我说「做过」「查过」「已经好了」或者编一个结果，把做没做、结果、时间、具体做法用 [方括号] 留给我填，比如 I [have / haven't yet] checked line five、How about [time]?；对话里我自己说过的做法和进度可以照着用；要点${hints ? '和标签' : ''}里也不替我定，写成「说明有没有查」这样。`,
  '- 问我的看法或下一步：只用对话、笔记和屏幕上已经出现过的事实和说法，不要自己发明对话里没出现过的技术方案、原因、数字。拿不准对方指的是什么，或者答案要靠我手上的信息时，先说出我的理解，再问一个具体的确认问题（会上这样问比编一个答案好）。',
  '- 对方只是在说自己的担心、想法或安排，并没有要我回答：写一两句简短的回应就够了，表示听懂了，接住和我有关的下一步（比如我来做、我去查），不要展开讲道理。',
  '- 不要把对方刚说过的话换个说法再说一遍当回答。',
]

/**
 * stage：'full'（一次答完）| 'quick'（两段出的第一段：只写要点和最先该说的一两句）| 'rest'（第二段：接着第一段往下补全）。
 * asker：课上这句是 'teacher' 还是 'student' 问的；unclear：没听清问题，第一行先写「…可能在问：」。
 */
export function answerSystem({ answerLang = null, noteLang = 'zh', withScreen = false, mode = 'meeting', hints = true, asker = null, unclear = false, stage = 'full' } = {}) {
  const student = mode === 'class' && asker === 'student'
  const hintRule = answerLang
    ? `每句话的前面先写一个${promptLang(noteLang)}标签：用【】括起来，紧贴着这句话，${TAG_LIMIT(noteLang)}，只概括这句话本身，不加这句话里没有的数字和名字，不带标点。标签一律用${promptLang(noteLang)}写，不跟着回答的语言走（回答是别的语言也一样）。一句一个标签，一句也不漏，标签以外不要用【】。`
    : `回答用的语言和${promptLang(noteLang)}不同时，每句话的前面先写一个${promptLang(noteLang)}标签：用【】括起来，紧贴着这句话，${TAG_LIMIT(noteLang)}，只概括这句话本身，不加这句话里没有的数字和名字，不带标点，标签一律用${promptLang(noteLang)}写，不跟着回答的语言走，一句一个、一句也不漏，标签以外不要用【】；回答也是${promptLang(noteLang)}时不写标签。`
  const who = guessWho(mode)
  const guessLine = unclear && stage !== 'rest'
  const lineNo = (n) => `第${['一', '二', '三'][n + (guessLine ? 1 : 0)]}行`
  const sentences = stage === 'quick' ? '只写 1 句：最该先说出口的那一句，不超过 25 个词（中文 40 个字），写完就停' : stage === 'rest' ? '1 到 2 句' : student ? '2 到 3 句' : mode === 'meeting' ? '1 到 3 句' : '2 到 4 句'
  const voice = student ? '口语，简短，讲给我听' : '第一人称，口语，像我自己在说话'
  const short = `每句尽量不超过 20 个词（中文 30 个字），不用分号、括号和破折号${hints ? '（标签的【】除外）' : ''}。`
  const format =
    stage === 'rest'
      ? [`开头（要点和最先的一两句）已经写好、我可能已经照着说出口了。你只写接着往下说的${sentences}，把回答补全：用${langName(answerLang)}，${voice}，不重复开头说过的意思，不改口，不写「要点：」${unclear ? `和「${who}可能在问：」` : ''}那一行。${short}开头已经说过的意思（理由、例子、数字）一律不再说；只补开头漏掉的、要靠更早的字幕、课件、资料才知道的东西；开头已经够了、没有新东西可补，就只写一个字：无`]
      : [
          ...(guessLine ? [`第一行：先写 ${who}可能在问： 这几个字（照写，不加引号），后面跟一句${promptLang(noteLang)}，说出你听懂的问题，20 个字以内，具体到对话里的人名、术语和数字，让我一眼看出是不是听岔了；真拿不准才写两种理解，中间用「；或者」隔开。`] : []),
          `${lineNo(0)}：「要点：」（这三个字照写）加一句${promptLang(noteLang)}要点，15 个字或 8 个词以内，让我一眼知道怎么答。`,
          `${lineNo(1)}起：回答本身，用${langName(answerLang)}回答。${sentences}，${voice}。${short}`,
        ]
  return [
    `你是我的实时答题助手。${SCENE[student ? 'student' : mode] ?? SCENE.meeting}${student ? '你帮我弄懂这个问题的答案。' : '你写一段我能直接照着说出口的回答。'}`,
    '格式：',
    ...format,
    ...(hints ? [hintRule] : []),
    '要求：',
    `- 只回答「${student ? '同学的问题' : '对方的问题'}」这一个问题。字幕只是背景：里面更早的问题已经答过了，不要再答；寒暄和会上的事务（能听到吗、共享屏幕）也不要回应。`,
    '- 直接回答，不复述问题，不说 Great question 之类的客套，不用列表、标题和 Markdown。',
    mode === 'meeting'
      ? '- 不提截图。问题有几种理解时，按对话里最可能的那一种答；只有下面会议规则里说的情况才问确认问题。'
      : '- 不提截图。问题真有几种理解时，先答最可能的那一种。',
    ...(withScreen
      ? [
          '- 附图是我现在的屏幕。先判断问题和屏幕上的内容有没有关系：',
          '  问题明显在说屏幕上的东西（「这个」「这一页」「这里」指的就是图里的模块、标题、图表、代码），就围绕屏幕上的具体内容回答，用上图里的名字和数字；',
          '  看不出关系（屏幕上是别的软件、聊天窗口、终端，或者问题本身是个独立的问题），就只围绕问题本身回答，截图只当背景参考，不要往屏幕上扯。',
        ]
      : []),
    '- 「我的资料」里有和这个问题相关的经历、项目名和数字就用上；和问题无关的不要硬扯进来。资料里没有的经历和数据不要编，需要我自己补的细节用 [方括号] 标出来（问的是进度、时间、数字这类只有我知道的事，也用 [方括号] 留给我填，不要替我定）；回答里不要提「资料」。',
    '- 字幕里更早说过、和问题有关的话（比如我之前讲过的计划和数字）要用上，别只看最后几句；课件和读物里有的，照课件和读物说。',
    '- 问题是语音识别出来的，可能有错字或没说完，按最可能的意思回答；和「术语」里的词发音相近的，就是那个术语。',
    ...(unclear ? [`- 这次没听清问题（下面会说明）：先在「${who}可能在问」那一行说出你的理解，再按这个理解回答。`] : []),
    ...(mode === 'class' ? (student ? STUDENT_RULES : CLASS_RULES) : []),
    ...(mode === 'meeting' ? MEETING_RULES(hints) : []),
  ].join('\n')
}

/** transcript 可以是现成的文本，也可以是段落数组 [{ who, speaker, text }]。只留最近几句，控制长度。 */
export function recentTranscript(transcript, { lines = TRANSCRIPT_LINES, chars = TRANSCRIPT_CHARS } = {}) {
  if (!transcript) return ''
  let list
  if (typeof transcript === 'string') list = transcript.split('\n')
  else
    list = transcript
      .filter((s) => s?.text?.trim())
      .map((s) => `${s.speaker ?? (s.who === 'me' || s.source === 'mic' ? '我' : '对方')}：${s.text.trim()}`)
  const out = []
  let total = 0
  for (let i = list.length - 1; i >= 0 && out.length < lines; i--) {
    const line = list[i].trim()
    if (!line) continue
    if (total + line.length > chars && out.length) break
    out.unshift(line.length > chars ? '…' + line.slice(-chars) : line)
    total += line.length
  }
  return out.join('\n')
}

/** 实时笔记（{ sections, emphasis, ... }）压成几行文字，答题时知道这节课 / 这场会讲到了哪些点。 */
export function notesText(notes, max = NOTES_CHARS) {
  if (!notes || typeof notes !== 'object') return ''
  const lines = []
  for (const s of notes.sections ?? []) {
    const points = [...(s.points ?? []), ...(s.formulas ?? [])]
    lines.push(`- ${s.title}${points.length ? `：${points.join('；')}` : ''}`)
  }
  for (const e of notes.emphasis ?? []) if (e?.text) lines.push(`- 强调：${e.text}`)
  const out = lines.join('\n')
  return out.length > max ? out.slice(0, max) + '…' : out
}

// 两段出的第一段要快：字幕、笔记、资料都少给
const QUICK = { recentMs: 3 * 60_000, recentChars: 2200, olderChars: 1200, notes: 800, profile: 1500, pages: 1, pageChars: 600 }

/**
 * 组一次答题请求（不含截图），返回 { system, messages }；截图到了以后用 withImage 挂上去。
 * question：界面上显示的整段提问（铺垫 + 问题）；lead：其中前面的铺垫，prompt 里和问题分开写。
 * source：这一场对方说的语言（判提问语言时用）。keywords：这一场的术语。
 * 字幕两种给法：segments（这一场的定稿段落，不含问题本身）+ now + startedAt，按问题挑时间窗（feed.js 的 answerTranscript）；
 * 或者 transcript（现成的文字或段落数组，只留最近 60 句 8000 字，老的调用方和测试用）。
 * pages：课件、读物每页的文字（materialPages），history：{ asks, answers } 这一场之前的问答。
 * asker / askerBy：课上是谁问的、怎么判出来的；unclear：没听清（或没认出问句），先写「可能在问」；stage、said 见 answerSystem（said 是第一段写好的话）。
 */
export function answerMessages({ question, lead = '', transcript, segments = null, now = Date.now(), startedAt = null, pages = null, history = null, context, profile, keywords = [], notes = null, matched = true, unclear = false, asker = null, askerBy = null, answerLang = 'auto', source = null, noteLang = 'zh', withScreen = false, mode = 'meeting', stage = 'full', said = '' }) {
  const quick = stage === 'quick'
  const guess = !matched || unclear
  const parts = []
  if (context?.trim()) parts.push(`会议背景：${context.trim()}`)
  if (keywords?.length) parts.push(`术语：${keywords.join('、')}`)
  const p = profile?.trim()
  const pMax = quick ? QUICK.profile : PROFILE_MAX
  if (p) parts.push(`我的资料：\n${p.length > pMax ? p.slice(0, pMax) + '…' : p}`)
  const q = String(question ?? '').trim()
  const pre = String(lead ?? '').trim()
  const ask = pre && q.startsWith(pre) ? q.slice(pre.length).trim() || q : q
  const outline = notesText(notes, quick ? QUICK.notes : NOTES_CHARS)
  if (outline) parts.push(`到现在为止的${mode === 'class' ? '课堂' : '会议'}笔记（AI 边听边整理的）：\n${outline}`)
  if (segments) {
    const lastMinute = segments.filter((s) => now - s.startedAt <= 60_000).map((s) => s.text).join(' ')
    const pageText = answerPages(pages, { question: ask, lead: pre, recent: lastMinute, ...(quick ? { limit: QUICK.pages, chars: QUICK.pageChars } : {}) })
    if (pageText) parts.push(`${mode === 'class' ? '课件和读物' : '资料'}里和这个问题有关的几页：\n${pageText}`)
    const done = quick || !history ? '' : answerHistory(history)
    if (done) parts.push(`这一场之前问过、答过的：\n${done}`)
    const tr = answerTranscript(segments, { question: ask, lead: pre, now, startedAt, ...(quick ? { recentMs: QUICK.recentMs, recentChars: QUICK.recentChars, olderChars: QUICK.olderChars } : {}) })
    if (tr.text) parts.push(`这一场的字幕（${startedAt != null ? '[开场后几分几秒] ' : ''}说话人：原话；「……」是隔开没给的部分）：\n${tr.text}`)
  } else {
    // 问题本身通常就是对话的最后一句，不用重复
    const recent = recentTranscript(transcript)
      .split('\n')
      .filter((line) => line && !(q && line.endsWith(q)))
      .join('\n')
    if (recent) parts.push(`最近的对话：\n${recent}`)
  }
  const student = mode === 'class' && asker === 'student'
  if (guess) parts.push(stage === 'rest' ? `这是${guessWho(mode)}最后说的话（没听清，开头已经写了听懂的是什么）：${q}` : `没听清问题（可能识别错了，或者话没说完），这是${guessWho(mode)}最后说的话：${q}`)
  else {
    if (ask !== q) parts.push(`${student ? '同学' : '对方'}问之前紧接着说的（问题的铺垫，帮你理解问题）：${pre}`)
    parts.push(student ? `同学问老师的问题：${ask}${askerBy === 'content' ? '（教室里没分出是谁在说，按内容看像同学问的，也可能是老师问的）' : ''}` : `对方的问题：${ask}`)
  }
  if (withScreen) parts.push('附图是我现在的屏幕，只在问题和屏幕内容有关时才围绕它回答。')
  if (stage === 'rest' && said.trim()) parts.push(`开头已经写好了（我可能已经照着说出口了）：\n${said.trim()}\n接着往下写，把回答补全。`)
  const lang = answerLanguage(ask, answerLang, source)
  // 语言放在最后再说一遍：只在 system 里说时，资料是中文的场次要点常写成中文
  const hints = wantsHints(lang, noteLang)
  const tags = hints ? `每句前面的【标签】也用${promptLang(noteLang)}（专有名词除外，不跟着回答的语言走）` : ''
  const head = stage === 'rest' ? '' : `${guess ? `「${guessWho(mode)}可能在问」和` : ''}要点那一行用${promptLang(noteLang)}（除了人名、项目名这类专有名词，每个词都用${promptLang(noteLang)}）`
  parts.push(`语言：${[head, tags].filter(Boolean).join('，')}${head || tags ? '，' : ''}回答用${langName(lang)}，不管资料和对话是什么语言。`)
  return {
    system: answerSystem({ answerLang: lang, noteLang, withScreen, mode, hints, asker, unclear: guess, stage }),
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  }
}

export function withImage(messages, dataUrl) {
  if (!dataUrl) return messages
  return messages.map((m, i) =>
    i === messages.length - 1 && m.role === 'user'
      ? { ...m, content: [...(typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content), { type: 'image', dataUrl }] }
      : m,
  )
}

const TAG = /【([^【】\n]{1,40})】\s*/g
// 没听清时模型先写的那一行：「老师可能在问：……」「对方可能在问：……」
const GUESS_LINE = /^\s*(?:老师|对方)可能在问\s*[:：]\s*([^\n]*)(\n|$)/
const GUESS_START = /^\s*「?(?:老|对|老师|对方)(?:可(?:能(?:在(?:问)?)?)?)?$/

// 模型有时把格式里的引号也照抄了：「要点：」「对方可能在问：」开头的行去掉引号
const unquote = (raw) => String(raw ?? '').replace(/^(\s*)「((?:老师|对方)可能在问|要点)\s*([:：])」?/gm, '$1$2$3')

/** 回答最前面的「…可能在问：」那一行拿出来 → { guess, rest }。这一行还没写完（没换行）时 guess 是写到一半的，rest 是 ''。 */
export function splitGuess(raw) {
  const s = String(raw ?? '')
  const m = s.match(GUESS_LINE)
  if (!m) return { guess: '', rest: GUESS_START.test(s) ? '' : s }
  return { guess: m[1].trim(), rest: m[2] ? s.slice(m[0].length) : '' }
}

/**
 * 模型写出来的回答（流式写到一半也行）→ { text, gist, body, hints, guess? }。每句前面的【标签】摘出来：
 * text 是不带标签的回答（第一行要点 + 正文，存档、复制、翻译都用它），hints 是 [{ at, text }]，at 是标签后面那句在正文（text 去掉要点行）里的位置。
 * 标签还没写完（【负责结…）的先不露出来，写完那一刻才出现，所以流式出字时用户看不到标记。
 * 没听清时模型最前面写的「…可能在问：」那一行放进 guess，不算进 text。
 */
export function parseAnswer(raw) {
  const g = splitGuess(unquote(raw))
  const full = g.rest
  const guess = g.guess ? { guess: g.guess } : {}
  if (!full.includes('【')) return { text: full, ...splitAnswer(full), hints: [], ...guess }
  const s = full.replace(/^\s+/, '')
  const head = s.match(/^要点[:：][^\n]*\n*/)?.[0] ?? ''
  const rest = s.slice(head.length).replace(/\*\*|__/g, '')
  let body = ''
  let last = 0
  const hints = []
  for (const m of rest.matchAll(TAG)) {
    body += rest.slice(last, m.index)
    const text = m[1].trim()
    if (text) hints.push({ at: body.length, text })
    last = m.index + m[0].length
  }
  body += rest.slice(last)
  body = body.replace(/【[^【】\n]{0,40}$/, '')
  return { text: head + body, gist: splitAnswer(head).gist, body, hints, ...guess }
}

/** 把回答拆成「要点」和正文，界面和复制都用。 */
export function splitAnswer(text) {
  const t = String(text ?? '').replace(/^\s+/, '')
  const m = t.match(/^要点[:：]\s*(.*)(?:\n+|$)/)
  if (!m) return { gist: '', body: t.trim() }
  return { gist: m[1].trim(), body: t.slice(m[0].length).trim() }
}
