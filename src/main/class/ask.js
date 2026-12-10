import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { clock } from '../prompts.js'
import { keywordList } from '../defaults.js'
import { materialPages } from './materials.js'
import { askMessages, askScope, coverOf, notesForAsk, pagesForAsk, parseAsk, parseSearch, slidesForAsk, transcriptForAsk, withAsked } from './askPrompt.js'
import { t, uiLang } from '../i18n.js'

// 问 AI：一问一答，流式出字，问答存进这一场的 session.asks（进行中和结束后都能问、都能看）。课堂、会议、面试都能问，prompt 按模式说「这节课 / 这场会 / 这场面试」。
// 还在进行：用正在记录的那场的字幕、笔记，AI 走这场的会员票（和翻译、答题一样，不另外开场次）。
// 结束以后：用存下来的整场（课堂还有课件），AI 走和会后整理一样的凭据（24 小时内算在这一场上，之后是每天的会后整理额度；自带 Key 不受影响）。
// source(sessionId) → { session, segments } | null：这一场正在记录时由引擎给；llm 和 aiStatus 是主进程里同一份（会员通道在里面）。
// 引擎的 segments 只是内存里最近 300 段（LIVE_KEEP，含还没定稿的），整场定稿的在 session.segments：两份按 id 合起来用，长课开头几小时也看得到。
// 联网：searchable(at) 说这次能不能搜（AI 服务是 DeepSeek 或会员才能），能搜时模型资料不够会先写「搜索：<搜索词>」，
// search({ query, askId, signal, sessionStartedAt? }) → [{ title, url, date, summary }] 去搜（失败抛错），再带上结果问一次。搜不成照常回答，记下 web.status。

const MAX_Q = 600
const HISTORY_KEEP = 200

/** 提问和回答的 id */
let seq = 0
const newId = () => `a${Date.now().toString(36)}${(++seq).toString(36)}`

function chineseError(e) {
  const msg = String(e?.message ?? e ?? '')
  if (/[一-鿿]/.test(msg)) return msg
  if (e?.name === 'TimeoutError' || /timed? ?out/i.test(msg)) return t('AI 回答超时，再试一次')
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network|socket/i.test(msg)) return t(`无法连接 AI 服务，请检查网络：{0}`, msg)
  return t(`回答失败：{0}`, msg || t('未知错误'))
}

const hhmm = (ms) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 一问一答的记录里存下来的字段 */
const STORED = ['id', 'q', 'quote', 'askedAt', 'after', 'status', 'cover', 'gist', 'points', 'src', 'next', 'web', 'error', 'usage']
const pick = (r) => Object.fromEntries(STORED.filter((k) => r[k] != null).map((k) => [k, r[k]]))

export class ClassAsk extends EventEmitter {
  constructor({ store, llm, aiStatus, search = null, searchable = () => false, source = () => null, projectOf = () => null, loadImage = (f) => `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}`, onSaved = () => {}, now = () => Date.now() }) {
    super()
    this.now = now
    this.store = store
    this.llm = llm
    this.search = search
    this.searchable = (at) => Boolean(search) && searchable(at)
    this.aiStatus = aiStatus // (at) → { ready, reason }，at 是下课后那场的开始时间，课上不给
    this.source = source
    this.projectOf = projectOf
    this.loadImage = loadImage
    this.onSaved = onSaved
    this.jobs = new Map() // 会议 id → { id, ctrl }
  }

  /** 这一场现在能不能问：→ { ready, reason, provider }。 */
  status(sessionId) {
    const live = this.source(sessionId)
    const session = live?.session ?? this.store.load(sessionId)
    return this.aiStatus(live ? null : session.startedAt)
  }

  /** 停掉这一场正在回答的那一问。 */
  stop(sessionId) {
    this.jobs.get(sessionId)?.ctrl.abort(new Error('stopped'))
  }

  /**
   * 问一个问题。quote：{ segId, sel? } 引用的那句字幕（sel 是在那句里选中的几个词）；replaceId：重试时换掉出错的那一条。
   * → { ok: true, id } | { ok: false, error }，答案通过 'update' 事件一点点来（status: streaming | done | stopped | error）。
   */
  async ask({ sessionId, question, quote = null, replaceId = null }) {
    const q = String(question ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_Q)
    if (!q) return { ok: false, error: t('问题是空的') }
    if (this.jobs.has(sessionId)) return { ok: false, error: t('上一个问题还在回答，等它答完或者先停止') }
    const live = this.source(sessionId)
    const session = live?.session ?? this.store.load(sessionId)
    // 没记模式的老记录是会议
    const mode = session.mode === 'class' || session.mode === 'interview' ? session.mode : 'meeting'
    const at = live ? null : session.startedAt
    const st = this.aiStatus(at)
    if (!st.ready) return { ok: false, error: st.reason, code: 'no-ai' }

    const merged = new Map((session.segments ?? []).map((s) => [s.id, s]))
    for (const s of live?.segments ?? []) merged.set(s.id, s)
    const segments = [...merged.values()].filter((s) => s?.text).sort((a, b) => a.startedAt - b.startedAt)
    const now = this.now()
    const dir = this.store.dir(sessionId)
    const base = session.startedAt
    const clockTime = live ? hhmm : (ms) => clock(ms - base)
    const seg = quote?.segId != null ? segments.find((s) => s.id === quote.segId) : null
    // 引用的是这一段里的某一句（sen 是第几句）或选中的几个词；段落本身在字幕里整段给了模型
    const sentence = seg && Number.isInteger(quote.sen) ? seg.sentences?.[quote.sen]?.text : null
    const quoted = seg ? { segId: seg.id, at: seg.startedAt, text: sentence || seg.text, ...(quote.sel && String(quote.sel).trim() !== (sentence || seg.text).trim() ? { sel: String(quote.sel).trim().slice(0, 300) } : {}) } : null
    const notes = session.liveNotes ?? null
    const terms = [
      ...(notes?.terms ?? []),
      ...segments.flatMap((s) => (s.sentences ?? []).flatMap((x) => x.terms ?? [])),
    ].filter((x) => x?.term)
    const query = [q, quoted?.text, quoted?.sel].filter(Boolean).join(' ')
    // 问的是哪段时间（刚才、最近十分钟、到现在、几点几分）：没正常结束的老记录按最后一句算结束
    const scope = askScope(q, { now, startedAt: base, endedAt: session.endedAt ?? segments.at(-1)?.startedAt ?? now, live: Boolean(live) })
    const transcript = transcriptForAsk(segments, { query, terms, quoteId: quoted?.segId ?? null, clockTime, mode, scope })
    const pageList = materialPages(session, dir)
    const pages = pagesForAsk(pageList, { query, terms, multi: new Set(pageList.map((p) => p.mat)).size > 1 })
    const slides = slidesForAsk(session.slides, { quoteAt: seg?.startedAt ?? null, clockTime })
    const project = this.projectOf(session)
    const history = (session.asks ?? []).filter((r) => r.id !== replaceId && (r.gist || r.points?.length))
    const quoteLine = quoted ? { no: [...transcript.refs].find(([, id]) => id === quoted.segId)?.[0] ?? null } : null
    const images = []
    for (const x of slides.attach) {
      try {
        images.push(this.loadImage(path.join(dir, x.file)))
      } catch {}
    }
    // 组一次请求：第一次问时 search 为真（能联网的 AI 服务才有）；搜过以后带上 web 再组一次
    const build = (extra) => {
      const prompt = askMessages({
        session,
        mode,
        live: Boolean(live) || !session.endedAt,
        now,
        nowLabel: live ? hhmm(now) : null,
        lang: uiLang(),
        context: project?.context ?? '',
        keywords: [...new Set([...keywordList({ keywords: project?.keywords ?? '' }), ...terms.map((x) => x.term)])],
        transcript,
        notes: notesForAsk(notes, undefined, mode),
        pages,
        slides,
        question: q,
        quote: quoted,
        quoteLine,
        history,
        ...extra,
      })
      if (images.length) {
        const last = prompt.messages.length - 1
        prompt.messages[last] = { ...prompt.messages[last], content: [{ type: 'text', text: prompt.messages[last].content }, ...images.map((dataUrl) => ({ type: 'image', dataUrl }))] }
      }
      return prompt
    }

    const id = newId()
    const ctrl = new AbortController()
    this.jobs.set(sessionId, { id, ctrl })
    const rec = { id, q, askedAt: now, after: !live && Boolean(session.endedAt), ...(quoted ? { quote: quoted } : {}) }
    const emit = (extra) => this.emit('update', { sessionId, ...rec, ...extra })
    // 回答途中意外出错（比如发界面更新时窗口已经没了）：清掉这一场的任务，不然之后每一问都回「上一个问题还在回答」；界面上这一条标成出错、写原因
    const fail = (e) => {
      console.error('[ask] 回答中途出错', e)
      if (this.jobs.get(sessionId)?.id === id) this.jobs.delete(sessionId)
      try {
        this.emit('update', { sessionId, ...rec, status: 'error', gist: '', points: [], src: [], next: [], error: chineseError(e) })
      } catch (e2) {
        console.error('[ask] 出错的这一条没能发给界面', e2)
      }
    }
    try {
      emit({ status: 'streaming', gist: '', points: [] })
    } catch (e) {
      fail(e)
      return { ok: false, error: chineseError(e) }
    }
    // 交给 AI 的字幕：几句、问的那段时间、实际给到的起止（日志里看得到，答非所问时先查这一行）
    const prompted = { transcript: transcript.shown, of: transcript.total, ...(scope ? { scope: scope.kind } : {}), ...(transcript.range ? { range: transcript.range } : {}) }
    const span = transcript.range ? `${clockTime(transcript.range.from)}–${clockTime(transcript.range.to)}` : '无'
    console.log(`[ask] ${sessionId} 「${q.slice(0, 40)}」字幕 ${transcript.shown}/${transcript.total} 句，${scope ? `问的是${scope.label}，` : ''}给到 ${span}`)
    this.#run({ sessionId, at, rec, build, search: this.searchable(at), ctrl, emit, replaceId, mode, usedImages: images.length, prompted }).catch(fail)
    return { ok: true, id }
  }

  /**
   * 问一次模型，边流边发 update。search 为真时盯着第一行：是「搜索：<搜索词>」就不露出来，这一行写完马上停掉这次请求。
   * → { raw, usage, error, query }：query 是模型要搜的词（没要搜是 null）。
   */
  async #stream({ prompt, at, ctrl, emit, search, web }) {
    let raw = ''
    let usage = null
    let last = 0
    let error = null
    let query = null
    const cut = new AbortController() // 看到「搜索：」那一行就停掉这次回答
    try {
      raw = await this.llm({
        model: 'answer',
        effort: 'none',
        maxOutputTokens: 1100,
        timeoutMs: 60_000,
        signal: search ? AbortSignal.any([ctrl.signal, cut.signal]) : ctrl.signal,
        system: prompt.system,
        messages: prompt.messages,
        ...(at != null ? { sessionStartedAt: at } : {}),
        onUsage: (u) => (usage = u),
        onDelta: (full) => {
          raw = full
          if (search && !query) {
            const s = parseSearch(full)
            if (s === 'wait') return
            if (s) {
              query = s.query
              cut.abort(new Error('search'))
              return
            }
          }
          if (query) return
          const now = Date.now()
          if (now - last < 70) return
          last = now
          const p = parseAsk(full, prompt.refs)
          emit({ status: 'streaming', gist: p.gist, points: p.points, cover: coverOf(p.cover, prompt.refs), ...(web ? { web } : {}) })
        },
      })
    } catch (e) {
      if (!cut.signal.aborted && (!ctrl.signal.aborted || ctrl.signal.reason?.message !== 'stopped')) error = chineseError(e)
      if (e?.partial && String(e.partial).trim()) raw = e.partial
    }
    // 整个回答就是那一行（流在换行前就结束了）
    if (search && !query && !error) {
      const s = parseSearch(raw, { final: true })
      if (s && s !== 'wait') query = s.query
    }
    return { raw, usage, error, query }
  }

  async #run({ sessionId, at, rec, build, search, ctrl, emit, replaceId, mode, usedImages, prompted }) {
    const t0 = Date.now()
    let prompt = build({ search })
    let pass = await this.#stream({ prompt, at, ctrl, emit, search })
    const usages = [pass.usage]
    let web = null
    const stoppedNow = () => ctrl.signal.aborted && ctrl.signal.reason?.message === 'stopped'
    if (pass.query && !stoppedNow()) {
      // 模型要联网查：界面写「正在联网查」，搜完（查不到、失败也一样）带上结果再问一次，这一次不再给搜索这一条
      web = { query: pass.query, status: 'searching' }
      emit({ status: 'streaming', gist: '', points: [], web })
      let results = null
      try {
        results = await this.search({ query: pass.query, askId: rec.id, signal: ctrl.signal, ...(at != null ? { sessionStartedAt: at } : {}) })
      } catch (e) {
        if (!stoppedNow()) console.warn('[ask] 联网搜索失败', e?.message ?? e)
      }
      web = { query: pass.query, status: results == null ? 'failed' : results.length ? 'ok' : 'empty', ...(results?.length ? { n: results.length } : {}) }
      if (!stoppedNow()) {
        emit({ status: 'streaming', gist: '', points: [], web })
        prompt = build({ web: { query: pass.query, results: results ?? [] } })
        pass = await this.#stream({ prompt, at, ctrl, emit, search: false, web })
        usages.push(pass.usage)
      }
    }
    const { raw } = pass
    let { error } = pass
    this.jobs.delete(sessionId)
    const stopped = stoppedNow()
    const p = parseAsk(raw, prompt.refs, { final: true })
    const has = Boolean(p.gist || p.points.length)
    if (!error && !stopped && !has) error = t('AI 没有给出回答，再试一次')
    const status = stopped ? 'stopped' : error ? 'error' : 'done'
    const sum = (k1, k2) => usages.reduce((a, u) => (u ? (a ?? 0) + (u[k1] ?? u[k2] ?? 0) : a), null)
    const out = {
      ...rec,
      status,
      cover: coverOf(p.cover, prompt.refs),
      gist: p.gist,
      points: p.points,
      src: status === 'error' ? [] : p.src,
      next: status === 'done' ? p.next : [],
      ...(web ? { web } : {}),
      ...(error ? { error } : {}),
      ...(usages.some(Boolean) ? { usage: { input: sum('prompt_tokens', 'input_tokens'), output: sum('completion_tokens', 'output_tokens') } } : {}),
    }
    if (has) {
      try {
        this.#save(sessionId, out, replaceId)
      } catch (e) {
        out.error = mode === 'class' ? t(`无法保存到这节课：{0}`, e.message) : t(`无法保存到这场记录：{0}`, e.message)
      }
    } else if (replaceId) {
      try {
        this.#save(sessionId, null, replaceId)
      } catch {}
    }
    this.emit('update', { sessionId, ...out, ms: Date.now() - t0, images: usedImages, prompted })
  }

  // 存进这一场的 asks；课堂笔记已经生成的话，末尾「课上问过的」跟着换成新的。
  // 会议纪要和面试总结不接：纪要常要转给别人，自己问 AI 的过程不该混进去
  #save(sessionId, rec, replaceId) {
    this.store.mutate(sessionId, (s) => {
      const list = (s.asks ?? []).filter((r) => r.id !== replaceId && r.id !== rec?.id)
      if (rec) list.push(pick(rec))
      list.sort((a, b) => a.askedAt - b.askedAt)
      s.asks = list.slice(-HISTORY_KEEP)
      if (s.mode === 'class' && s.summary?.markdown) s.summary.markdown = withAsked(s.summary.markdown, s.asks, s.startedAt)
    })
    this.onSaved(sessionId)
  }
}
