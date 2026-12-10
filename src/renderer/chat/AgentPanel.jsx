// 问 AI 借画布笔记的 agent 那一套（2026-11-25 方案 B，主进程 class/askAgent.js）：对话框和画布笔记的 AI 对话同一套组件。
// - 输入框底行「谁来答 · 模型 · 想多久」（本机 Claude Code、Codex、Gemini、OpenCode，加 MeetCaption 那一家：会员或设置里那家 Key），
//   下面「记笔记 ·《这节课的上课记录》」（连了画布笔记的库才有）和「全能模式」（只有本机命令行能开）两行；
// - 回答：头上谁答的、AI 做的每一步、正文（〔14:32〕这种时间点一下回到那句字幕）、等点头时两颗按钮「不要 · 可以，…」、
//   回答下面那排：拷贝、插进上课记录、撤回这一轮的改动，右边快捷回复（还是不懂、换个方式讲、自己的 AI 命令）；
// - 顶上一行：这段对话问了几问、「+」新对话、钟表看这节课收起来的几段和这门课别的几节问过的。
// 消息存在主进程（画布笔记的对话目录，地方是这节课的上课记录），这里只画、发问、收 ask:event。
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AiInput, useComposer, useConvPick } from '@cn/ai-chat/composer'
import { AnswerTurn, UserTurn } from '@cn/ai-chat/turns'
import { AnswerBar, ChangeBar } from '@cn/ai-chat/answer-bar'
import { AiError } from '@cn/ai-chat/ai-error'
import { NewBelow, useFollow } from '@cn/ai-chat/follow'
import { Greeting, QuickRow } from '@cn/ai-chat/greeting'
import { EngineLogo } from '@cn/ai-chat/engine-logo'
import { ChatToc } from '@cn/ai-chat/chat-toc'
import { askLine, quoteAsks, quoteLead } from './captions.jsx'
import { NoAi } from './member.jsx'

/** 点头那一下的动作（步骤行「等你点头：删除 rm …」里的 kind）：按钮上写「可以，删除」 */
const verbOf = (kind, env) =>
  ({ delete: env.t('删除'), push: env.t('推送'), send: env.t('发送'), submit: env.t('提交'), upload: env.t('上传'), pay: env.t('付款'), login: env.t('登录'), outside: env.t('运行此命令') })[kind] ?? env.t('执行')

export function AgentPanel({ store, host, env }) {
  const s = useSyncExternalStore(store.sub, store.get)
  const live = host.mode === 'live'
  const when = live ? 'live' : 'after'
  const kind = host.kind() ?? 'meeting'
  const words = env.words(kind)
  const c = useComposer((m) => env.toast({ title: m, type: 'info' }))
  const cp = useConvPick(null, (p) => void env.call('askSetPick', p), (m) => env.toast({ title: m, type: 'info' }))
  const listRef = useRef(null)
  const fol = useFollow(listRef)
  const pageFollow = useRef(false)
  const [menu, setMenu] = useState(null)
  const ctx = { host, env, live, kind, words }
  const own = s.eng?.own ?? 'meetcaption'
  const isOwn = cp.pick.engine === own
  // 每一问上面那一行写什么时候问的：课上写钟点；课后页上，课上问的写开始后多久，下课以后问的写「下课后」
  const askedAt = (ms) => (ms == null ? '' : live ? env.fmtTime(ms) : host.endedAt?.() && ms > host.endedAt() ? words.after : env.fmtOffset(ms - host.base()))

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

  /* ---------- 发问 ---------- */

  async function submit(text, { quote: q = store.get().quote } = {}) {
    const now = store.get()
    if (now.busy || (!now.ready && isOwn)) return
    const typed = text ?? c.text
    const question = typed.trim() || (q ? (q.sel && q.sel !== q.text ? env.t('「{0}」是什么？', q.sel) : env.t('这句什么意思？')) : '')
    if (!question) return
    const sent = c.text
    if (text == null) c.clear()
    store.setQuote(null)
    store.set({ busy: true, live: { text: '', steps: [], ask: null } })
    store.follow()
    const r = await env.call('askStart', { sessionId: host.sessionId(), question, quote: q ? { segId: q.segId, sel: q.sel, sen: q.sen } : null })
    if (!store.alive) return
    if (env.failed(r)) {
      store.set({ busy: false, live: null })
      if (text == null) c.setText(sent)
      if (q) store.setQuote(q)
      if (r?.code === 'no-ai') store.setReady(false, r.error || store.get().reason)
      else env.toast({ title: env.t('没能提问'), message: r?.error, type: 'error' })
    }
  }
  store.submit = submit

  /* ---------- 对话 ---------- */

  const msgs = s.msgs
  const lastAi = [...msgs].reverse().find((m) => m.role === 'ai')
  const replies = s.replies ?? { on: [], more: [] }
  const replyBtn = (x) => ({ id: x.id, label: x.mine ? x.name : env.t(x.name), icon: x.id === 'another' ? 'lightbulb' : 'logo', onClick: () => submit(x.say.replace(/\{这条回答\}|\{this answer\}/g, (lastAi?.text ?? '').slice(0, 600)), { quote: null }) })

  async function revert(m) {
    const r = await env.call('askRevert', host.sessionId(), m.change.commit.hash)
    if (env.failed(r)) return env.toast({ title: env.t('无法撤销'), message: r?.error, type: 'error' })
    env.toast({ title: env.t('已撤销这一轮的改动'), type: 'success' })
    store.markReverted(m.id)
  }
  async function insert(m) {
    const r = await env.call('askInsert', host.sessionId(), m.id)
    if (env.failed(r)) return env.toast({ title: env.t('没能插进上课记录'), message: r?.error, type: 'error' })
    env.toast({ title: env.t('插进了这节课的上课记录'), type: 'success' })
  }

  const turns = []
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (m.role === 'user') {
      const q = m.quote
      // 问的时间只在一串对话开头写一次（和上一问隔了 10 分钟以上再写），照画布笔记读 PDF；引用了字幕的那一问照样写引的是谁哪一句
      const prev = [...msgs.slice(0, i)].reverse().find((x) => x.role === 'user')
      const head = !prev || (m.time ?? 0) - (prev.time ?? 0) > 10 * 60_000
      turns.push(
        <Fragment key={`u${m.id}`}>
          {(head || q) && <div className="daysep num">{head ? askLine(askedAt(m.time), q ?? null, ctx) : askLine('', q, ctx).replace(/^ · /, '')}</div>}
          <UserTurn text={m.text ?? ''} tocLabel={m.text ?? ''} {...(q ? { quote: q.sel || q.text, onQuote: () => host.jump(q.segId, q.sen), quoteTip: env.t('回到这句字幕') } : {})} />
        </Fragment>,
      )
      continue
    }
    const isLast = m === lastAi && !s.live
    const acts = [{ id: 'copy', icon: 'copy', label: env.t('拷贝'), tip: env.t('拷贝这条回答'), flash: { icon: 'check', label: env.t('已拷贝') }, onClick: () => env.copy(m.text ?? '') }]
    if (s.linked && m.text && !m.old) acts.push({ id: 'insert', icon: 'notebook-pen', label: env.t('插进上课记录'), tip: env.t('把这条回答写进这节课上课记录末尾「问 AI」那一节'), onClick: () => insert(m) })
    if (m.change?.commit && !m.change.reverted) acts.push({ id: 'undo', icon: 'refresh-cw', label: env.t('撤销'), tip: env.t('撤销这一轮 AI 在库中修改的 {0} 个文件', Object.keys(m.change.kinds ?? {}).length), onClick: () => revert(m) })
    turns.push(
      <AnswerTurn key={`a${m.id}`} msg={m.id} src={env.t('AI 的回答')} testId="mc-answer" conv={`meetcaption:${host.sessionId()}`} head={m.by ? { by: m.by } : null} steps={m.steps ?? []} {...(m.text ? { text: m.text } : {})}>
        {m.error && <AiError raw={m.error} noSwitch onRetry={() => submit(msgs[i - 1]?.text ?? '', { quote: msgs[i - 1]?.quote ?? null })} />}
        {m.done && !m.error && <div className="mc-ask-stopped">{env.t('已停止')}</div>}
        {m.warn && <div className="mc-ask-stopped">{m.warn}</div>}
        {m.text && !m.error && (
          <AnswerBar
            acts={acts}
            logo={cp.pick.engine === own ? <Ico env={env} name="sparkles" size={12} /> : <EngineLogo id={cp.pick.engine} size={12} />}
            replies={isLast && !s.busy ? replies.on.map(replyBtn) : []}
            moreReplies={isLast && !s.busy ? replies.more.map(replyBtn) : []}
            on={isLast}
            text={{ more: env.t('这条回答还能做什么'), moreTip: env.t('更多'), moreReplies: env.t('接着问（这一排放不下的）') }}
            className="ans-acts"
            testId="mc-answer-bar"
          />
        )}
      </AnswerTurn>,
    )
  }
  // 正在答的那一条
  if (s.live) {
    const L = s.live
    turns.push(
      <AnswerTurn key="live" msg="live" src={env.t('AI 的回答')} testId="mc-answer" conv={`meetcaption:${host.sessionId()}`} head={{ by: cp.label }} steps={L.steps} thinking={!L.text && !L.steps.length ? words.wait : null} {...(L.text ? { text: L.text } : {})}>
        {L.ask && (
          <div className="mc-ask-confirm" data-part="等你点头" data-ask={L.ask.id}>
            <ChangeBar reject={{ label: env.t('拒绝'), onClick: () => answer(L.ask, false) }} accept={{ label: env.t('允许{0}', verbOf(L.ask.kind, env)), icon: 'check', onClick: () => answer(L.ask, true) }} solid />
          </div>
        )}
      </AnswerTurn>,
    )
  }
  function answer(ask, ok) {
    void env.call('askConfirm', ask.id, ok)
    store.set({ live: { ...store.get().live, ask: null } })
  }

  /* ---------- 空的、快捷问法 ---------- */

  const empty = !turns.length ? <Greeting engine={cp.pick.engine === own ? null : cp.pick.engine} ask={live && host.elapsed() < 3 * 60_000 ? words.early : words.desc[when]} testId="mc-greet" /> : null
  let quick = []
  if (s.quote) quick = quoteAsks(s.quote, ctx).map((x) => ({ text: x, go: () => submit(x) }))
  else if (!turns.length && !c.text.trim()) {
    const term = [...(host.terms?.() ?? [])].reverse().find((x) => x?.term)?.term
    quick = [...words.starters[when], ...(term ? [words.term(term)] : [])].map((x) => ({ text: x, go: () => submit(x, { quote: null }) }))
  }
  const canAsk = !isOwn || s.ready
  const placeholder = !canAsk ? env.t('AI 不可用，连接后即可提问') : s.quote ? env.t('问这一句，直接按 ↵ 就是「这句什么意思」') : words.placeholder

  // 全能模式：只有本机命令行能开（MeetCaption 那一家是内置工具循环，只有课堂工具和库里的笔记）
  const omni = {
    ...cp.omni,
    on: cp.omni.on && !isOwn,
    off: isOwn || cp.none,
    say: {
      on: env.t('可读写本机文件、运行命令、联网'),
      off: s.linked ? env.t('关着：只用课堂工具和画布笔记库里的笔记') : env.t('关着：只用课堂工具（字幕、课件、实时笔记、待办）'),
      disabled: env.t('只有本机命令行（Claude Code、Codex、Gemini、OpenCode）能开全能模式'),
      tip: [env.t('打开：与在终端中使用{0}相同，AI 可读写本机文件、运行命令、联网搜索，删除、推送、发消息、上传、付款、登录前会先确认。', cp.omni.engine), env.t('关着：AI 只用这节课的字幕、课件、实时笔记，连了画布笔记的库时也读写库里的笔记。'), env.t('两种模式下每轮改动提交一次，可撤销；与画布笔记的全能模式是同一个开关。')].join('\n'),
    },
    onToggle: () => void env.call('askSetOmni', !cp.omni.on),
  }
  const note = s.linked ? { main: Boolean(s.eng?.note), side: false, target: s.label, onMain: () => void env.call('askSetNote', !s.eng?.note), onSide: () => {}, onTarget: () => {}, noSide: true, fixedTarget: true } : null
  // 输入框下面那一行只在 MeetCaption 那一家时写（会员要看得到用的是场次）；本机命令行那句写在谁来答菜单里（照画布笔记只两行）
  const below = !canAsk ? <NoAi reason={s.reason} env={env} /> : isOwn ? <div className="mc-ask-what">{s.eng?.member ? env.t('会员的 AI：用这一场的场次，不用 Key') : words.what[when]}</div> : null

  /* ---------- 顶上那一行和对话菜单 ---------- */

  const asks = msgs.filter((m) => m.role === 'user').length
  async function openMenu() {
    if (menu) return setMenu(null)
    const r = await env.call('askHistory', host.sessionId())
    setMenu({ other: env.failed(r) ? [] : r })
  }
  useEffect(() => {
    if (!menu) return
    const off = (e) => !e.target.closest?.('.mc-ask-menu, .mc-ask-conv') && setMenu(null)
    const esc = (e) => e.key === 'Escape' && setMenu(null)
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', esc)
    return () => (document.removeEventListener('mousedown', off), document.removeEventListener('keydown', esc))
  }, [menu])

  return (
    <>
      <div className="mc-ask-top" data-part="对话头">
        <button type="button" className={'mc-ask-conv' + (menu ? ' open' : '')} data-testid="mc-ask-history" title={env.t('这节课之前的几段、这门课别的几节')} aria-haspopup="menu" aria-expanded={Boolean(menu)} onClick={openMenu}>
          <Ico env={env} name="message-square-text" size={13} />
          <span className="truncate">{asks ? env.t('这段对话 · {0} 问', asks) : env.t('新对话')}</span>
          <Ico env={env} name="chevron-down" size={12} />
        </button>
        <span className="mc-ask-top-sp" />
        <button type="button" className="mc-ask-new" data-testid="mc-ask-new" title={env.t('新对话（此对话收起，可从对话菜单切回）')} aria-label={env.t('新对话')} disabled={!asks || s.busy} onClick={() => store.newChat()}>
          <Ico env={env} name="plus" />
        </button>
      </div>
      {menu && (
        <div className="mc-ask-menu" data-testid="mc-ask-menu" role="menu">
          <div className="mh">{kind === 'class' ? env.t('这节课') : env.t('这一场')}</div>
          <button type="button" className="mi on" role="menuitem" onClick={() => setMenu(null)}>
            <Ico env={env} name="check" size={14} />
            <span className="t truncate">{msgs.find((m) => m.role === 'user')?.text ?? env.t('新对话')}</span>
            <span className="n num">{asks ? env.t('现在 · {0} 问', asks) : env.t('现在')}</span>
          </button>
          {s.older.map((o) => (
            <button key={o.id} type="button" className="mi" role="menuitem" data-testid="mc-ask-older" onClick={() => (setMenu(null), store.switchOlder(o.id))}>
              <span className="ck" />
              <span className="t truncate">{o.label || env.t('（没有问题）')}</span>
              <span className="n num">{env.t('{0} · {1} 问', env.fmtTime(o.at), o.asks ?? 0)}</span>
            </button>
          ))}
          {menu.other.length > 0 && <div className="mh">{kind === 'class' ? env.t('这门课别的几节') : env.t('这个项目别的几场')}</div>}
          {menu.other.map((o) => (
            <button key={o.sessionId} type="button" className="mi" role="menuitem" data-testid="mc-ask-other" onClick={() => (setMenu(null), env.openSession(o.sessionId))}>
              <span className="ck" />
              <span className="t truncate">{o.title}</span>
              <span className="n num">{env.t('{0} 问', o.asks)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="msgs-box mc-ask-box">
        <div className={'msgs mc-ask-msgs' + (empty ? ' greeting' : '')} ref={live ? listRef : undefined} data-part="对话">
          {empty ?? turns}
        </div>
        {live && <NewBelow f={fol} />}
        {live && asks > 0 && <ChatToc list={listRef} sides={[]} openSide={null} onSide={() => {}} />}
      </div>
      <div className="mc-ask-composer" data-part="输入框">
        {quick.length > 0 && canAsk && <QuickRow items={quick} testId="mc-quick" />}
        <AiInput
          c={c}
          placeholder={placeholder}
          hint={env.t('↵ 发送 · ⇧↵ 换行')}
          lead={s.quote ? quoteLead(s.quote, ctx, () => (store.setQuote(null), c.ta.current?.focus())) : null}
          images={false}
          disabled={!canAsk}
          running={Boolean(s.busy)}
          sendDisabled={!c.text.trim() && !s.quote}
          picks={cp.picks}
          omni={omni}
          note={note}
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
          below={below}
        />
      </div>
    </>
  )
}

/** MeetCaption 自己的图标（顶上那两颗） */
function Ico({ env, name, size = 15 }) {
  return <span className="mc-ic" aria-hidden="true" dangerouslySetInnerHTML={{ __html: env.iconSvg(name, size) }} />
}
