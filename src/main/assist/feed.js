// AI 回答的喂料：认提问是谁问的（课上老师还是同学）、快捷键挑哪一句、交给模型哪些字幕和课件。
// 不引 electron，引擎、单测和测试集（test/ai-eval）都直接用。
import { isCutOff, isQuestion, questionPart } from './question.js'
import { tokenize } from '../speaker.js'

/* ---------------- 课上是谁问的 ---------------- */

// 同学问老师的口气：先道歉、叫老师；问「我们要不要、能不能」；问考试作业这些安排；请老师再讲一遍；说自己没听懂
const STUDENT = [
  /^(?:sorry|excuse me|professor|prof\b|sir\b|miss\b|ma'?am\b|teacher\b)/i,
  /\b(?:can|could|may|should|do|did|will|would|are|must|have) (?:we|i)\b(?! (?:say|agree|think)\b)/i,
  /\b(?:midterm|final exam|exam|quiz|homework|assignment|deadline|due|bibliography|footnotes?|word count|slides|recording|captions?|office hours|grade|grading)\b/i,
  /\b(?:can|could) you (?:please )?(?:explain|repeat|go over|say) (?:that |it |this )?(?:again|once more)\b|\bdid you (?:say|mean)\b|\byou (?:said|mentioned)\b/i,
  /\bi (?:don'?t|didn'?t|do not) (?:understand|get|follow)\b|\bi(?:'m| am) (?:confused|not sure|lost)\b|\bi (?:think i )?missed\b|\bi have a question\b/i,
  /^(?:wait|so|but|and)\b[^?]*\?$/i, // 接着老师的话追问一句：So they blamed the patients?
  /老师[，,。]|请问老师|老师(?:我想问|请问)|我们(?:要不要|需不需要|能不能|可不可以|是不是|要|需要)|会(?:不会)?考|作业|截止|交(?:不交|吗)|没听懂|没听清|再讲一(?:遍|下)|能不能再/,
]
// 老师问全班的口气：冲着大家、有没有人；你们觉得；第几个问题；举手、用自己的话说
const TEACHER = [
  /\b(?:anyone|anybody|everyone|everybody|someone|somebody|you all|you guys|class|students)\b/i,
  /\b(?:what|how|why) do you (?:all |guys )?(?:think|see|read|make of)\b|\bdo you (?:all )?agree\b|\bwould you say\b|\bwhy do you think\b/i,
  // 拿全班刚读过、讲过的东西来问：thinking about what we just read / remember what we said
  /\b(?:what|that|which|as) we (?:just |already )?(?:read|said|saw|discussed|talked about|covered|learned)\b|\bremember\b|\bthinking about\b/i,
  /\b(?:first|second|third|next|last|another|final|follow[- ]up|quick) question\b|\blet me ask\b|\bi(?:'m going to| want to|'d like to| would like to) (?:ask|hear)\b|\braise your hand\b|\bin your own words\b|\bdon'?t say\b|\bgive me\b|\bwho (?:can|wants to|knows)\b/i,
  /大家|同学们|各位|有没有人|谁(?:能|来|知道|想)|你们(?:觉得|认为|怎么看|说)|我问(?:一下)?大家|第[一二三四五六七八九十\d]+个问题|举手/,
]
// 一段里有没有不是提问的话（老师常先评一句、讲一句再问；同学的提问常常一段就只有那一问）
const sentencesOf = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?。！？])\s*/u).filter(Boolean)
const wordCount = (text) => (String(text).match(/\p{Script=Han}|[\p{L}\p{N}'-]+/gu) ?? []).length

/** 一句被认成提问的话按内容和口气像谁问的：→ { asker: 'teacher' | 'student', cue: 命中的说法数（0 是按默认） } */
export function askerByContent(text, prev = null) {
  const s = STUDENT.filter((re) => re.test(text)).length
  const t = TEACHER.filter((re) => re.test(text)).length
  if (s !== t) return { asker: s > t ? 'student' : 'teacher', cue: Math.abs(s - t) }
  // 紧跟在老师的提问后面的提问：多半是同学接着答、顺带反问（I think there were mission hospitals… Did they get serum too?）
  if (prev?.question && prev.asker !== 'student') return { asker: 'student', cue: 1 }
  // 一段就只有一两句短问话：同学举手问的样子。老师的提问前后常带着讲解、点评
  const parts = sentencesOf(text)
  const short = wordCount(text) <= 22 && parts.every((x) => isQuestion(x) || wordCount(x) <= 4)
  return { asker: short ? 'student' : 'teacher', cue: 0 }
}

/**
 * 课堂分人靠不靠得住：这一场除了我以外分出了不止一个人（Soniox 把同学分成了「说话人 2」这些）才算。
 * 教室麦克风常常分不出来（除了我全是「老师」），这时按内容判。
 */
export function speakersSplit(segments) {
  const names = new Set()
  for (const s of segments ?? []) if (s.who === 'other' && s.speaker) names.add(s.speaker)
  return names.size > 1
}

/**
 * 课上一句提问是谁问的 → { asker, by }。by：'speaker'（分人分出来的）| 'content'（按内容和口气猜的）。不是课堂返回 null。
 * prev：前面最近的一段对方的话（已经判过的，带 question、asker）。
 */
export function askerOf(seg, { mode, split = false, prev = null, teacher = '老师' } = {}) {
  if (mode !== 'class' || seg?.who !== 'other') return null
  if (split && seg.speaker) return { asker: seg.speaker === teacher ? 'teacher' : 'student', by: 'speaker' }
  return { asker: askerByContent(seg.text, prev).asker, by: 'content' }
}

/* ---------------- 快捷键挑哪一句 ---------------- */

// 一段对方的话后面我说过话（我回答过了）
const repliedTo = (segs, i) => segs.slice(i + 1).some((x) => x.who === 'me' && wordCount(x.text) >= 4)

/** 像在问、可是没说完或听岔了：停在 the / and、句尾的 is that / or，或者整段没有句末标点 */
export function unclearAsk(text) {
  const t = String(text ?? '').trim()
  if (!t) return false
  if (isCutOff(t)) return true
  if (/[.!?。！？]$/.test(t)) return false
  return /\b(?:is|are|was|were|did|do|does|can|could|would|will|what|why|how|when|where|which|who|or)(?:\s+(?:that|it|this|you|we|they))?\s*[,，]?$/i.test(t) || /(?:吗|呢|是不是|对吧|还是)$/.test(t)
}

/**
 * 快捷键「回答刚才的问题」挑哪一句。segments：按时间排的段落（含我说的），now：按键的时刻。
 * 规矩：最近 90 秒里对方的提问，从新到旧；我已经接着说过话的（答过了）跳过；课上先挑老师问的，没有老师的才答同学的。
 * 最新一段对方的话像在问又没说完（话说一半、听岔了），比它更早的提问都不算，就答它，标 unclear（回答先写「可能在问」）。
 * 一句提问也没认出来：拿我上次说话以后对方说的最后两段，matched 为 false。
 * → { text, segId, matched, unclear, asker, askerBy } | null
 */
export function pickQuestion(segments, { now = Date.now(), windowMs = 90_000, mode = 'meeting' } = {}) {
  const all = (segments ?? []).filter((s) => s?.text?.trim())
  const isOther = (s) => (s.who ? s.who === 'other' : s.source !== 'mic')
  const other = all.filter(isOther)
  if (!other.length) return null
  const recent = all.filter((s) => !s.startedAt || now - s.startedAt <= windowMs)
  const pool = recent.some(isOther) ? recent : all.slice(all.indexOf(other.at(-2) ?? other.at(-1)))
  const split = mode === 'class' && speakersSplit(all)
  const asked = []
  let prev = null
  for (let i = 0; i < pool.length; i++) {
    const s = pool[i]
    if (!isOther(s)) continue
    const q = s.question || isQuestion(s.text)
    // 引擎定稿时判过的照用（判的时候看得到更早的话）
    const who = q ? (s.asker ? { asker: s.asker, by: s.askerBy ?? 'content' } : askerOf(s, { mode, split, prev })) : null
    if (q && !repliedTo(pool, i)) asked.push({ s, who })
    prev = { ...s, question: q, asker: who?.asker }
  }
  const last = pool.filter(isOther).at(-1)
  const pickOne = (x) => ({ text: questionPart(x.s.text), segId: x.s.id, matched: true, unclear: false, asker: x.who?.asker ?? null, askerBy: x.who?.by ?? null })
  const newest = asked.at(-1)
  if (last && newest?.s !== last && unclearAsk(last.text) && !repliedTo(pool, pool.indexOf(last))) return { text: last.text.trim(), segId: last.id, matched: false, unclear: true, asker: null, askerBy: null }
  const teacher = [...asked].reverse().find((x) => x.who?.asker !== 'student')
  if (teacher) return pickOne(teacher)
  if (newest) return pickOne(newest)
  const lastMe = pool.findLastIndex((s) => !isOther(s))
  const tail = pool.slice(lastMe + 1).filter(isOther)
  const two = (tail.length ? tail : pool.filter(isOther)).slice(-2)
  return { text: two.map((s) => s.text.trim()).join(' '), segId: two.at(-1).id, matched: false, unclear: true, asker: null, askerBy: null }
}

/* ---------------- 交给模型的字幕 ---------------- */

const STOP = new Set(
  'the a an and or but is are was were be been being to of in on at for with that this these those it its you we they i me my our your their he she him her them not do does did have has had what how why when where who whom which can could will would should may might must just so if then than there here from by as about into also very really like one two any some all more most other such only own same too again further once um uh yeah okay ok right well now let us me say said get got going think know mean thing things kind sort lot bit really actually basically'.split(' '),
)
const STOP_ZH = new Set('的了是在我你他她它们这那有和就都也还要会能吗呢吧啊嗯说个一不么什怎为'.split(''))

// 拿去对字幕的词：英文去掉虚词、三个字母以下的；中文取两个字的词（单个汉字太泛）
export function feedTokens(text) {
  const toks = tokenize(text)
  const out = new Set()
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i]
    if (/\p{Script=Han}/u.test(w)) {
      const n = toks[i + 1]
      if (n && /\p{Script=Han}/u.test(n) && !STOP_ZH.has(w) && !STOP_ZH.has(n)) out.add(w + n)
    } else if (w.length > 3 && !STOP.has(w)) out.add(w.replace(/(?:'s|s)$/, ''))
  }
  return out
}

const hits = (want, text) => {
  if (!want.size) return 0
  const have = feedTokens(text)
  let n = 0
  for (const w of want) if (have.has(w)) n++
  return n
}

const clockOf = (ms, startedAt) => {
  const s = Math.max(0, Math.round((ms - startedAt) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const pad = (x) => String(x).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`
}

/**
 * 交给 AI 回答的字幕：时间窗按问题要，不写死最近几分钟。
 * 最近 recentMs 里的全给（从后往前，放不下 recentChars 就停）；更早的里和问题（连同铺垫、最近一分钟的话）有共同词的段落挑出来，
 * 带上前后各一段，按时间排，中间隔开的地方写「……」，一共不超过 olderChars。问的是「again / 再说一遍 / 刚才说的」这类时，我说过的话加分。
 * segments：按时间排的定稿段落（不含问题本身），startedAt：开场时间（行首写开场后几分几秒）。→ { text, from, older }
 */
export function answerTranscript(segments, { question = '', lead = '', now = Date.now(), startedAt = null, recentMs = 6 * 60_000, recentChars = 5000, olderChars = 4000, speakerOf = null } = {}) {
  const list = (segments ?? []).filter((s) => s?.text?.trim())
  const name = speakerOf ?? ((s) => s.speaker ?? (s.who === 'me' || s.source === 'mic' ? '我' : '对方'))
  const line = (s) => `${startedAt != null ? `[${clockOf(s.startedAt, startedAt)}] ` : ''}${name(s)}：${s.text.trim()}`
  const keep = new Set()
  let used = 0
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i]
    if (now - s.startedAt > recentMs && keep.size) break
    const n = line(s).length
    if (used + n > recentChars && keep.size) break
    keep.add(i)
    used += n
  }
  const first = keep.size ? Math.min(...keep) : list.length
  const lastMinute = list.filter((s) => now - s.startedAt <= 60_000).map((s) => s.text).join(' ')
  // 问题本身的词算 2 分，铺垫和最近一分钟的话里的词算 1 分；够 4 分的才挑（一个常见词碰上不算）
  const askQ = feedTokens(question)
  const ctx = new Set([...feedTokens(`${lead} ${lastMinute}`)].filter((w) => !askQ.has(w)))
  const recall = /\b(?:again|earlier|before|you (?:said|mentioned|told)|remind|last time|recap)\b|刚才说|之前说|前面说|再说一遍|再讲一遍|回顾/i.test(`${question} ${lead}`)
  const scored = []
  for (let i = 0; i < first; i++) {
    const s = list[i]
    const q = hits(askQ, s.text)
    let score = q * 2 + hits(ctx, s.text)
    if (recall && s.who === 'me' && q) score += 2
    if (score >= 4) scored.push({ i, score })
  }
  scored.sort((a, b) => b.score - a.score || b.i - a.i)
  let older = 0
  const picked = new Set()
  for (const { i } of scored) {
    for (const j of [i - 1, i, i + 1]) {
      if (j < 0 || j >= first || picked.has(j)) continue
      const n = line(list[j]).length
      if (older + n > olderChars) continue
      picked.add(j)
      older += n
    }
    if (older >= olderChars) break
  }
  const idx = [...picked, ...keep].sort((a, b) => a - b)
  const out = []
  idx.forEach((i, k) => {
    if (k && i !== idx[k - 1] + 1) out.push('……')
    out.push(line(list[i]))
  })
  return { text: out.join('\n'), from: list[first]?.startedAt ?? null, older: picked.size }
}

/**
 * 课件、读物里和这个问题最相关的几页 → 文字（标着哪份第几页），没有相关的是 ''。
 * 问题里的词算两倍，铺垫和最近一分钟的话里的词算一倍；每个词再按它在几页里出现过打折（页页都有的 serum 不如只有一页有的 village），
 * 加起来够一个问题词碰上一页独有的那么多才给。pages：class/materials.js 的 materialPages() [{ matName, n, text }]。
 */
export function answerPages(pages, { question = '', lead = '', recent = '', limit = 3, chars = 1000 } = {}) {
  const want = feedTokens(`${question} ${lead}`)
  const near = feedTokens(recent)
  const list = (pages ?? []).filter((p) => p.text?.trim()).map((p) => ({ p, toks: feedTokens(p.text) }))
  const df = new Map()
  for (const { toks } of list) for (const w of toks) df.set(w, (df.get(w) ?? 0) + 1)
  const weight = (w) => Math.log(1 + list.length / (df.get(w) ?? 1))
  const scored = list
    .map(({ p, toks }) => {
      let score = 0
      for (const w of toks) score += (want.has(w) ? 2 : near.has(w) ? 1 : 0) * weight(w)
      return { p, score }
    })
    .filter((x) => x.score >= 3 * Math.log(2))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
  return scored.map(({ p }) => `《${p.matName}》第 ${p.n} 页：${p.text.trim().replace(/\s*\n\s*/g, '；').slice(0, chars)}`).join('\n')
}

/** 这一场之前问过的：问 AI 的问答和 AI 回答过的提问，最近几条，每条一行。 */
export function answerHistory({ asks = [], answers = [] } = {}, { limit = 4, chars = 900 } = {}) {
  const rows = [
    ...(asks ?? []).filter((r) => r?.q && r.gist).map((r) => ({ at: r.askedAt ?? 0, text: `我问 AI：${r.q} → ${r.gist}` })),
    ...(answers ?? []).filter((a) => a?.question && a.text && !a.error).map((a) => ({ at: a.startedAt ?? 0, text: `答过的提问：${a.question.slice(0, 200)} → ${a.text.split('\n')[0].replace(/^要点[:：]\s*/, '')}` })),
  ]
    .sort((a, b) => a.at - b.at)
    .slice(-limit)
  const text = rows.map((r) => `- ${r.text}`).join('\n')
  return text.length > chars ? text.slice(-chars) : text
}
