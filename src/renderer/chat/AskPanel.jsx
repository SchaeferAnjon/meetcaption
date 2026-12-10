// 问 AI 的对话那一格（2026-11-25 起用共用的 @cn/ai-chat，样子和画布笔记读 PDF 的对话一样）：
// 空对话（Greeting + 输入框上面一排 QuickRow）、你问的那句（UserTurn，引用的字幕照读 PDF「问的那一句」画，点了回到那句）、
// AI 的回答（AnswerTurn：覆盖写在回答头那一行；回答下面那排 AnswerBar：拷贝、依据、接着问）、跟着最新的往下滚（useFollow、「↓ 新回答」）、输入框（AiInput）。
// MeetCaption 自己的几样都交给这些组件画：字幕上下文（captions.jsx）、回答的覆盖（answer.jsx）、会员额度（member.jsx，输入框下面那一行）。
// 问答由主进程一点点发来（ask:update），存在这一场的 session.asks 里；这里只管画和发问（store 在 index.jsx）。
import { Fragment, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { AiInput, useComposer } from '@cn/ai-chat/composer'
import { AnswerTurn, UserTurn } from '@cn/ai-chat/turns'
import { AnswerBar } from '@cn/ai-chat/answer-bar'
import { AiError } from '@cn/ai-chat/ai-error'
import { NewBelow, useFollow } from '@cn/ai-chat/follow'
import { Greeting, QuickRow } from '@cn/ai-chat/greeting'
import { askLine, quoteAsks, quoteLead, quoteText, sourceActs } from './captions.jsx'
import { answerHead, answerMarkdown, answerText, waitText } from './answer.jsx'
import { NoAi } from './member.jsx'

export function AskPanel({ store, host, env }) {
  const s = useSyncExternalStore(store.sub, store.get)
  const live = host.mode === 'live'
  const when = live ? 'live' : 'after'
  const kind = host.kind() ?? 'meeting'
  const words = env.words(kind)
  const c = useComposer((m) => env.toast({ title: m, type: 'info' }))
  // 课上：右栏这一格自己滚，跟着最新的（人往上翻就停、「↓ 新回答」）；课后：整页在滚，输入框贴在页面底部，问了才滚到底
  const listRef = useRef(null)
  const fol = useFollow(listRef)
  const pageFollow = useRef(false)
  const timeOfSeg = (segId, at) => {
    const ms = host.seg(segId)?.startedAt ?? at
    if (ms == null) return ''
    return live ? env.fmtTime(ms) : env.fmtOffset(ms - host.base())
  }
  const o = { env, words, timeOfSeg }
  const ctx = { host, env, live, kind, words }
  const whenOf = (r) => (r.after ? words.after : live ? env.fmtTime(r.askedAt) : env.fmtOffset(r.askedAt - host.base()))

  // 外面（index.jsx）叫的：聚焦输入框、回到最底
  store.focus = () => c.ta.current?.focus({ preventScroll: true })
  store.follow = () => (live ? fol.follow() : ((pageFollow.current = true), scrollPage()))
  const scrollPage = () => {
    const el = host.scrollEl?.()
    if (el && store.root.offsetParent !== null) el.scrollTop = el.scrollHeight
  }

  useLayoutEffect(() => {
    if (live) fol.stick()
    else if (pageFollow.current) scrollPage()
  }, [s.v])
  useEffect(() => {
    if (live) return
    const el = host.scrollEl?.()
    if (!el) return
    const on = () => store.root.offsetParent !== null && (pageFollow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80)
    el.addEventListener('scroll', on, { passive: true })
    return () => el.removeEventListener('scroll', on)
  }, [])

  /* ---------- 提问 ---------- */

  async function submit(text, { quote: q = store.get().quote, replaceId = null } = {}) {
    const now = store.get()
    if (!now.ready || now.busy) return
    const typed = text ?? c.text
    const question = typed.trim() || (q ? (q.sel && q.sel !== q.text ? env.t('「{0}」是什么？', q.sel) : env.t('这句什么意思？')) : '')
    if (!question) return
    const sent = c.text
    if (text == null) c.clear()
    store.setQuote(null)
    store.follow()
    const r = await env.call('askStart', { sessionId: host.sessionId(), question, quote: q ? { segId: q.segId, sel: q.sel, sen: q.sen } : null, replaceId })
    if (!store.alive) return
    if (env.failed(r)) {
      if (text == null) c.setText(sent)
      if (q) store.setQuote(q)
      if (r?.code === 'no-ai') store.setReady(false, r.error || store.get().reason)
      else env.toast({ title: env.t('没能提问'), message: r?.error, type: 'error' })
    }
  }
  store.submit = submit

  function retry(r) {
    store.remove(r.id)
    host.forget?.(r.id)
    submit(r.q, { quote: r.quote ?? null, replaceId: r.id })
  }

  /* ---------- 对话 ---------- */

  const recs = s.records
  const lastId = recs.at(-1)?.id
  const turns = recs.map((r, i) => {
    const done = r.status === 'done' || r.status === 'stopped'
    const md = answerMarkdown(r, env)
    const isLast = r.id === lastId
    const q = r.quote
    const src = done && md ? sourceActs(r.src, ctx) : { acts: [], menu: [] }
    // 接着问（AI 给的两三句问法）：最新那条答完、能问时放在右边那排快捷回复
    const next = isLast && r.status === 'done' && s.ready && !s.busy ? (r.next ?? []) : []
    return (
      <Fragment key={r.id}>
        <div className="daysep num">{askLine(whenOf(r), q, ctx)}</div>
        <UserTurn
          text={r.q}
          tocLabel={r.q}
          {...(q ? { quote: quoteText(q, host), onQuote: () => host.jump(q.segId, q.sen), quoteTip: env.t('回到这句字幕') } : {})}
        />
        <AnswerTurn
          msg={i}
          src={env.t('AI 的回答')}
          testId="mc-answer"
          conv={`meetcaption:${host.sessionId()}`}
          head={answerHead(r, o)}
          thinking={waitText(r, o)}
          {...(md ? { text: md } : {})}
        >
          {r.status === 'error' && <AiError raw={r.error || env.t('没答完')} noSwitch onRetry={() => retry(r)} />}
          {r.status === 'stopped' && <div className="mc-ask-stopped">{env.t('已停止')}</div>}
          {done && md && (
            <AnswerBar
              acts={[{ id: 'copy', icon: 'copy', label: env.t('拷贝'), tip: env.t('拷贝这条回答'), flash: { icon: 'check', label: env.t('已拷贝') }, onClick: () => env.copy(answerText(r)) }, ...src.acts]}
              menu={src.menu}
              replies={next.map((x) => ({ id: x, label: x, icon: 'reply', onClick: () => submit(x, { quote: null }) }))}
              on={isLast}
              text={{ more: env.t('这条回答还能做什么'), moreTip: env.t('更多'), moreReplies: env.t('接着问（这一排放不下的）') }}
              className="ans-acts"
              testId="mc-answer-bar"
            />
          )}
        </AnswerTurn>
      </Fragment>
    )
  })

  /* ---------- 空的、输入框上面那一排 ---------- */

  const early = live && host.elapsed() < 3 * 60_000
  const empty = !recs.length ? <Greeting engine={null} ask={early ? words.early : words.desc[when]} testId="mc-greet" /> : null
  // 引用了一句：现成问法；空对话：起手问法（加上最近一个术语）。打了字、AI 用不了时收起
  let quick = []
  if (s.ready && s.quote) quick = quoteAsks(s.quote, ctx).map((x) => ({ text: x, go: () => submit(x) }))
  else if (s.ready && !recs.length && !c.text.trim()) {
    const term = [...(host.terms?.() ?? [])].reverse().find((x) => x?.term)?.term
    quick = [...words.starters[when], ...(term ? [words.term(term)] : [])].map((x) => ({ text: x, go: () => submit(x, { quote: null }) }))
  }

  const placeholder = !s.ready ? env.t('AI 不可用，连接后即可提问') : s.quote ? env.t('问这一句，直接按 ↵ 就是「这句什么意思」') : words.placeholder

  return (
    <>
      <div className="msgs-box mc-ask-box">
        <div className={'msgs mc-ask-msgs' + (empty ? ' greeting' : '')} ref={live ? listRef : undefined} data-part="对话">
          {empty ?? turns}
        </div>
        {live && <NewBelow f={fol} />}
      </div>
      <div className="mc-ask-composer" data-part="输入框">
        {quick.length > 0 && <QuickRow items={quick} testId="mc-quick" />}
        <AiInput
          c={c}
          placeholder={placeholder}
          hint={env.t('↵ 发送 · ⇧↵ 换行')}
          lead={s.quote ? quoteLead(s.quote, ctx, () => (store.setQuote(null), c.ta.current?.focus())) : null}
          images={false}
          disabled={!s.ready}
          running={Boolean(s.busy)}
          sendDisabled={!c.text.trim() && !s.quote}
          onSend={() => submit()}
          onStop={() => env.call('askStop', host.sessionId())}
          onNotice={(m) => env.toast({ title: m, type: 'info' })}
          {...(live ? { list: listRef } : {})}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && !e.shiftKey && !e.metaKey) {
              e.preventDefault()
              submit()
            }
          }}
          below={s.ready ? <div className="mc-ask-what">{words.what[when]}</div> : <NoAi reason={s.reason} env={env} />}
        />
      </div>
    </>
  )
}
