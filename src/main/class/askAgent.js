// 问 AI 的主进程这一半（2026-11-25 方案 B）：借画布笔记的 agent 跑（打包好的 src/agent/dist/agent.mjs，src/agent/index.ts），
// 这里只管 MeetCaption 自己的几样：这一问的课堂上下文（字幕、课件、实时笔记、截图）、谁来答和开关记在设置里（settings.ask）、
// 会员和自带 Key 那一家怎么问模型（交给内置工具循环）、问答事件发给界面（ask:event）、课堂笔记末尾「课上问过的」照旧（session.asks）。
// 打包好的 agent 不在（公开仓库没有画布笔记的代码）时 load() 返回 null，主进程照旧用 class/ask.js。
import fs from 'node:fs'
import path from 'node:path'
import { slidesForAsk, withAsked } from './askPrompt.js'
import { materialPages } from './materials.js'
import { clockOf } from './askTools.js'
import { t, uiLang } from '../i18n.js'

const HISTORY_KEEP = 200

/** 打包好的 agent（没有就是 null） */
export async function loadAgentModule(file = new URL('../../agent/dist/agent.mjs', import.meta.url)) {
  try {
    return await import(file.href ?? file)
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes('agent.mjs')) return null
    throw e
  }
}

/** 一段消息里的字（StoredMsg 的 text） */
const firstPara = (s) => String(s ?? '').trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ').slice(0, 300) ?? ''

export class AskAgent {
  /**
   * mod：agent.mjs；store：会议库；settings；llm、search、canSearch、aiStatus：主进程那几样（会员通道在里面）；
   * source(id) → { session, segments } | null（正在记录的那一场）；projectOf(session)；canvas：画布笔记联动（vault()、writable()）；
   * notesDir：画布笔记的设置目录（没有是 null）；ownDir：MeetCaption 的设置目录；emit(payload)：发给界面；loadImage(file) → dataUrl
   */
  constructor({ mod, store, settings, llm, search, canSearch, aiStatus, source, projectOf, canvas, notesDir, ownDir, emit, loadImage, onSaved = () => {}, onTodos = () => {}, now = () => Date.now() }) {
    Object.assign(this, { mod, store, settings, llm, search, canSearch, aiStatus, source, projectOf, canvas, emit, loadImage, onSaved, onTodos, now })
    this.jobs = new Map() // 会议 id → AbortController
    this.agent = new mod.MeetAgent({
      notesDir,
      ownDir,
      // 内置工具循环问模型：和翻译、答题同一个 complete()；会员时带上这一场的开始时间（下课后算会后整理的凭据）
      chat: (o) =>
        this.llm({
          model: o.model || 'answer',
          effort: 'none',
          maxOutputTokens: 2400,
          timeoutMs: 120_000,
          system: o.system,
          messages: o.messages.map((m) => ({ role: m.role, content: m.content })),
          signal: o.signal,
          onDelta: o.onDelta,
          ...(this.at != null ? { sessionStartedAt: this.at } : {}),
        }),
      // 本机命令行不经会员服务器：菜单里那几家后面写一句（会员关心的「扣不扣场次」）
      cliNote: t('不扣场次'),
      own: () => {
        const st = this.aiStatus(this.at)
        const member = this.settings.get().plan === 'member'
        return { label: member ? t('会员 DeepSeek') : t('{0}（设置里那家）', st.label), ready: Boolean(st.ready), reason: st.reason ?? '', model: member ? 'deepseek-flash' : this.settings.get().llmAnswerModel || this.settings.get().llmFastModel || '', note: member ? t('用这一场的场次') : t('设置里那家') }
      },
    })
    this.at = null
  }

  /** 设置里记的那几样（ask：谁来答、模型、想多久、全能、记笔记） */
  prefs() {
    return this.settings.get().ask ?? {}
  }

  /** 全能模式：设置里拨过就用它；没拨过跟画布笔记的设置 › AI（没装画布笔记时开着，和画布笔记的默认一样） */
  omni() {
    const own = this.prefs().omni
    if (typeof own === 'boolean') return own
    try {
      return this.agent.store.omni()
    } catch {
      return true
    }
  }

  /** 这一问用谁：设置里选过的那一家还能用就用它，不然默认（本机 Claude Code，没装时 MeetCaption 那一家） */
  pick() {
    const p = this.prefs()
    const { list } = this.agent.engines()
    const ok = (id) => list.some((e) => e.id === id && e.path)
    const engine = p.engine && ok(p.engine) ? p.engine : ok(this.agent.defaultEngine()) ? this.agent.defaultEngine() : (list.find((e) => e.path)?.id ?? this.mod.MEET_ENGINE)
    return { engine, ...(engine === p.engine && p.model ? { model: p.model } : {}), ...(engine === p.engine && p.effort ? { effort: p.effort } : {}) }
  }

  /** 这一场的记录（正在记录的用引擎手里的） */
  #session(sessionId) {
    const live = this.source(sessionId)
    return { live, session: live?.session ?? this.store.load(sessionId) }
  }

  /** 这一场的对话放在哪：连了库、写进了库就是那篇上课记录 */
  place(sessionId) {
    const { session } = this.#session(sessionId)
    const v = this.canvas?.writable?.() ?? null
    const c = session.canvas
    const record = v && c?.vault === v && c.file && fs.existsSync(path.join(v, c.file)) ? c.file : null
    return this.agent.placeOf({ sessionId, title: session.title ?? '', vault: record ? v : null, record })
  }

  /** 引擎菜单、开关（界面 ask:engines） */
  engines(sessionId) {
    const { live, session } = this.#session(sessionId)
    this.at = live ? null : session.startedAt
    const { list, none } = this.agent.engines()
    const p = this.place(sessionId)
    return { list, pick: this.pick(), omni: this.omni(), note: Boolean(this.prefs().note), none, linked: Boolean(p.record), own: this.mod.MEET_ENGINE, member: this.settings.get().plan === 'member' }
  }

  setPick(p) {
    if (!p || typeof p.engine !== 'string') throw new Error(t('AI 参数不对'))
    this.settings.update({ ask: { engine: p.engine, model: typeof p.model === 'string' ? p.model : '', effort: typeof p.effort === 'string' ? p.effort : '' } })
  }

  setOmni(on) {
    this.settings.update({ ask: { omni: Boolean(on) } })
  }

  setNote(on) {
    this.settings.update({ ask: { note: Boolean(on) } })
  }

  /** 这一场的对话（界面 ask:chat）：现在这段的消息、收起来的几段；以前一问一答的老记录（session.asks）没有对话时读成消息 */
  chat(sessionId) {
    const p = this.place(sessionId)
    const c = this.agent.store.chat(p.root, p.place)
    let msgs = c.msgs
    if (!msgs.length && !this.agent.store.olderList(p.root, p.place).length) {
      const { session } = this.#session(sessionId)
      msgs = oldAsks(session.asks ?? [])
    }
    return { msgs, older: this.agent.store.olderList(p.root, p.place), place: p.place, label: p.label, linked: Boolean(p.record), busy: this.jobs.has(sessionId), replies: this.agent.replies(p.record ? p.root : null) }
  }

  /** 「+」新对话：问过的这段收起来 */
  newChat(sessionId) {
    const p = this.place(sessionId)
    this.agent.store.shelve(p.root, p.place)
    return this.chat(sessionId)
  }

  /** 切回收起来的一段 */
  switchOlder(sessionId, id) {
    const p = this.place(sessionId)
    this.agent.store.switchOlder(p.root, p.place, Number(id))
    return this.chat(sessionId)
  }

  /** 同一门课别的几节问过的（历史按课分组）：这一场所在项目里问过 AI 的几场 */
  history(sessionId) {
    const { session } = this.#session(sessionId)
    const out = []
    for (const r of this.store.records?.() ?? []) {
      if (r.id === sessionId || r.projectId !== session.projectId) continue
      let s
      try {
        s = this.store.load(r.id)
      } catch {
        continue
      }
      const p = this.place(r.id)
      const c = this.agent.store.chat(p.root, p.place)
      const asks = c.msgs.filter((m) => m.role === 'user')
      const n = asks.length || (s.asks?.length ?? 0)
      if (!n) continue
      out.push({ sessionId: r.id, title: r.title || s.title || r.id, startedAt: r.startedAt, asks: n, first: asks[0]?.text ?? s.asks?.[0]?.q ?? '' })
    }
    return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, 30)
  }

  /** 这一问的课堂上下文（课堂工具、【这节课】用） */
  #ctx(sessionId) {
    const { live, session } = this.#session(sessionId)
    const merged = new Map((session.segments ?? []).map((s) => [s.id, s]))
    for (const s of live?.segments ?? []) merged.set(s.id, s)
    const segments = [...merged.values()].filter((s) => s?.text).sort((a, b) => a.startedAt - b.startedAt)
    const dir = this.store.dir(sessionId)
    const at = live ? null : session.startedAt
    const mode = session.mode === 'class' || session.mode === 'interview' ? session.mode : 'meeting'
    return {
      session,
      segments,
      live: Boolean(live),
      now: this.now(),
      mode,
      dir,
      pages: materialPages(session, dir),
      notes: session.liveNotes ?? null,
      project: this.projectOf(session) ?? null,
      linked: false,
      ...(this.canSearch(at) ? { search: (query, signal) => this.search({ query, askId: `ask-${Date.now()}`, signal, ...(at != null ? { sessionStartedAt: at } : {}) }) } : {}),
      // 没连库时 AI 记的待办：记进这一场的待办（首页「待办」里看得到），重新提取待办时留着（summary.js）
      todo: async (text, due) => {
        this.store.mutate(sessionId, (s) => {
          const items = s.summary?.items ?? []
          items.push({ id: `ask-${Date.now().toString(36)}`, text, due, dueText: null, owner: 'me', projectId: s.projectId, quote: '', at: null, done: false, source: 'ask' })
          s.summary = { ...(s.summary ?? {}), items }
        })
        this.onTodos(sessionId)
        // ui-text-keep：交给 AI 的工具结果
        return `记好了：这一场的待办里多了一条（${text}${due ? `，${due}` : ''}）。`
      },
    }
  }

  /** 问一次（界面 ask:start）→ { ok, id } | { ok: false, error, code }；字、步骤、要点头、答完都走 ask:event */
  async ask({ sessionId, question, quote = null }) {
    const q = String(question ?? '').replace(/\s+\n/g, '\n').trim().slice(0, 4000)
    if (!q) return { ok: false, error: t('问题是空的') }
    if (this.jobs.size) return { ok: false, error: t('上一个问题还在回答，等它答完或者先停止') }
    const ctx = this.#ctx(sessionId)
    const p = this.place(sessionId)
    ctx.linked = Boolean(p.record)
    this.at = ctx.live ? null : ctx.session.startedAt
    const pick = this.pick()
    // 会员 / 设置里那家才看 AI 能不能用（场次、Key）；本机命令行不经会员服务器，余额为 0 也能问
    if (pick.engine === this.mod.MEET_ENGINE) {
      const st = this.aiStatus(this.at)
      if (!st.ready) return { ok: false, error: st.reason, code: 'no-ai' }
    }
    const seg = quote?.segId != null ? ctx.segments.find((s) => s.id === quote.segId) : null
    const sentence = seg && Number.isInteger(quote.sen) ? seg.sentences?.[quote.sen]?.text : null
    const quoted = seg ? { segId: seg.id, at: seg.startedAt, text: sentence || seg.text, ...(quote.sel && String(quote.sel).trim() !== (sentence || seg.text).trim() ? { sel: String(quote.sel).trim().slice(0, 300) } : {}) } : null
    const slides = slidesForAsk(ctx.session.slides, { quoteAt: seg?.startedAt ?? null, clockTime: clockOf(ctx) })
    const images = []
    for (const x of slides.attach) {
      try {
        const data = this.loadImage(path.join(ctx.dir, x.file))
        images.push({ mime: 'image/jpeg', data: data.slice(data.indexOf(',') + 1), path: path.join(ctx.dir, x.file) })
      } catch {}
    }
    const ac = new AbortController()
    this.jobs.set(sessionId, ac)
    const send = (e) => this.emit({ sessionId, ...e })
    const askedAt = this.now()
    this.agent
      .ask(p, { sessionId, ctx, question: q, quote: quoted, images, slides, pick, omni: this.omni(), note: Boolean(this.prefs().note) && Boolean(p.record), lang: uiLang(), signal: ac.signal, onEvent: send })
      .then((ai) => this.#remember(sessionId, { q, quoted, askedAt, ai, live: ctx.live, ended: Boolean(ctx.session.endedAt) }))
      .catch((e) => {
        console.error('[ask] 回答中途出错', e)
        send({ type: 'done', msg: { id: -1, role: 'ai', time: Date.now(), text: '', error: String(e?.message ?? e) } })
      })
      .finally(() => this.jobs.delete(sessionId))
    return { ok: true }
  }

  /** 课堂笔记末尾「课上问过的」照旧：这一问的要点记进 session.asks（会议纪要、面试总结不接） */
  #remember(sessionId, { q, quoted, askedAt, ai, live, ended }) {
    if (!ai?.text || ai.error) return
    try {
      this.store.mutate(sessionId, (s) => {
        const list = s.asks ?? []
        list.push({ id: `c${ai.id}-${askedAt.toString(36)}`, q, askedAt, after: !live && ended, status: 'done', gist: firstPara(ai.text), points: [], ...(quoted ? { quote: quoted } : {}) })
        list.sort((a, b) => a.askedAt - b.askedAt)
        s.asks = list.slice(-HISTORY_KEEP)
        if (s.mode === 'class' && s.summary?.markdown) s.summary.markdown = withAsked(s.summary.markdown, s.asks, s.startedAt)
      })
      this.onSaved(sessionId)
    } catch (e) {
      console.warn('[ask] 没能记进这一场', e.message)
    }
  }

  stop(sessionId) {
    this.jobs.get(sessionId)?.abort()
  }

  /** 两颗按钮（可以 / 不要） */
  confirm(id, ok) {
    this.agent.answer(String(id), Boolean(ok))
  }

  /** 撤回那一轮的提交 */
  revert(sessionId, hash) {
    const p = this.place(sessionId)
    return this.agent.revert(p.root, String(hash))
  }

  /** 插进文档：这条回答写进上课记录末尾 */
  insert(sessionId, msgId) {
    const p = this.place(sessionId)
    return this.agent.insert(p, Number(msgId), { sessionId, ctx: this.#ctx(sessionId) })
  }

  /** 这一场现在能不能问（界面 ask:status）：本机命令行一直能问；MeetCaption 那一家看会员、Key */
  status(sessionId) {
    const { live, session } = this.#session(sessionId)
    if (this.pick().engine !== this.mod.MEET_ENGINE) return { ready: true }
    return this.aiStatus(live ? null : session.startedAt)
  }
}

/** 以前一问一答的老记录（session.asks）读成对话消息：问的那句、回答（要点 + 几条） */
export function oldAsks(asks) {
  const out = []
  let id = 0
  for (const a of [...asks].sort((x, y) => x.askedAt - y.askedAt)) {
    if (!a?.q) continue
    out.push({ id: ++id, role: 'user', time: a.askedAt, text: a.q, ...(a.quote ? { quote: a.quote } : {}) })
    const points = (a.points ?? []).map((p) => (p.tex != null ? `$$${p.tex}$$` : `- ${p.text}`)).join('\n')
    out.push({ id: ++id, role: 'ai', time: a.askedAt, text: [a.gist ?? '', points].filter(Boolean).join('\n\n'), ...(a.error ? { error: a.error } : {}), old: true })
  }
  return out
}
