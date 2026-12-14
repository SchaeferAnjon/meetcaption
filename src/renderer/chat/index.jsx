// 问 AI 的对话框打包进口（pnpm run build:chat → src/renderer/chat/dist/chat.js、chat.css，IIFE，挂在 window.mcChat）。
// MeetCaption 别的界面还是普通脚本、没有打包器；只有这一块用 React 和共用的 @cn/ai-chat，所以只给它打包（为什么见 docs/DEVELOPMENT.md「问 AI 的对话框」）。
// 普通脚本那边（control/ask.js 的 askPanel）调 mcChat.askPanel(host, env)，拿回来的和以前那个面板一样：
// { root, update, load, refreshStatus, quote, focus, scrollEnd, busy, count, destroy }，view-live.js、view-meeting.js 不用改。
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { installHost, setAgentHost } from './host.jsx'
import { AskPanel } from './AskPanel.jsx'
import { AgentPanel } from './AgentPanel.jsx'
import { linkTimes, segAtLabel } from './times.js'
import '@cn/ai-chat/chat.css'
import './chat.css'
// 画布笔记的彩色 App 图标（task-a7qv9）：家族共用的那一份（@cn/family），打包时内嵌成 data: 地址；「在画布笔记里继续」用它
import canvasNotesIcon from '../../../../../packages/family/icons/canvas-notes-small.svg'

let installed = false

/** 一个面板的状态：问答（按提问时间排）、能不能问、正在答哪一条、引用的那句；变了叫一声重画 */
function makeStore(root) {
  let st = { v: 0, records: [], ready: true, reason: '', busy: null, quote: null }
  const subs = new Set()
  const set = (patch) => {
    st = { ...st, ...patch, v: st.v + 1 }
    for (const f of [...subs]) f()
  }
  return {
    root,
    alive: true,
    get: () => st,
    sub: (f) => (subs.add(f), () => void subs.delete(f)),
    set,
    setQuote: (quote) => set({ quote }),
    setReady: (ready, reason = '') => set({ ready, reason }),
    remove: (id) => set({ records: st.records.filter((r) => r.id !== id) }),
    // AskPanel 画出来以后填上
    focus: () => {},
    follow: () => {},
    submit: async () => {},
  }
}

/**
 * host：和以前一样（control/ask.js 顶上的说明）：mode、kind()、sessionId()、base()、seg(id)、jump、openNote、openSlide、openPage、elapsed()、terms()、notes()、
 * forget(id)、onSeen()、onState(ready)、scrollEl()（课后整页在滚的那一块）。
 * env：普通脚本那边的工具（control/ask.js 的 chatEnv）。
 */
function askPanel(host, env) {
  if (!installed) {
    installHost(env)
    installed = true
  }
  if (env.agent?.()) return agentPanel(host, env)
  const live = host.mode === 'live'
  const root = document.createElement('div')
  root.className = `ask-body mc-ask reading-ai${live ? '' : ' is-after'}`
  const store = makeStore(root)
  // 共用组件的悬停提示写在 data-tip 上（画布笔记有提示层认它）；MeetCaption 没有那一层，指上去时抄进 title，系统的提示照样出
  root.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('[data-tip]')
    if (el && !el.title) el.title = el.dataset.tip
  })
  const reactRoot = createRoot(root)
  // 第一次同步画好：外面马上要聚焦输入框、量高度
  flushSync(() => reactRoot.render(<AskPanel store={store} host={host} env={env} />))

  const isShown = () => root.offsetParent !== null

  function update(a) {
    if (!store.alive || !a?.id || a.sessionId !== host.sessionId()) return
    const st = store.get()
    const i = st.records.findIndex((r) => r.id === a.id)
    const records = [...st.records]
    if (i < 0) {
      records.push({ ...a })
      store.follow()
    } else records[i] = { ...records[i], ...a }
    let busy = st.busy
    if (a.status === 'streaming') busy = a.id
    else if (busy === a.id) busy = null
    store.set({ records, busy })
    if (a.status !== 'streaming' && !isShown()) host.onSeen?.()
  }

  function load(asks) {
    const records = [...asks].sort((x, y) => x.askedAt - y.askedAt).map((a) => ({ ...a, sessionId: host.sessionId() }))
    store.set({ records, busy: records.find((r) => r.status === 'streaming')?.id ?? null })
    // 课上：右栏里最新的在底下；课后：整页从头看，不把标签和标题滚走
    if (live) requestAnimationFrame(() => store.follow())
  }

  /** 现在能不能问：向主进程要（课上走这一场的票，下课后走会后的凭据，自带 Key 一直能问） */
  async function refreshStatus() {
    const r = await env.call('askStatus', host.sessionId())
    if (!store.alive || env.failed(r) || !r) return
    const ready = r.ready !== false
    const st = store.get()
    if (ready === st.ready && (r.reason ?? '') === st.reason) return
    store.setReady(ready, r.reason ?? '')
    host.onState?.(ready)
  }
  refreshStatus()

  return {
    root,
    update,
    load,
    refreshStatus,
    quote: (q) => {
      const seg = q ? host.seg(q.segId) : null
      const sentence = Number.isInteger(q?.sen) ? seg?.sentences?.[q.sen]?.text : ''
      store.setQuote(q ? { segId: q.segId, at: seg?.startedAt, sen: Number.isInteger(q.sen) ? q.sen : undefined, sel: q.sel || '', text: q.text || sentence || seg?.text || '' } : null)
      requestAnimationFrame(() => store.focus())
    },
    focus: () => store.focus(),
    scrollEnd: () => requestAnimationFrame(() => store.follow()),
    busy: () => store.get().busy,
    count: () => store.get().records.length,
    destroy: () => {
      store.alive = false
      // 卸载放到下一轮：destroy 常在别的渲染（换页）里被叫
      setTimeout(() => reactRoot.unmount(), 0)
    },
  }
}

/**
 * 借画布笔记的 agent 那一套（主进程 class/askAgent.js 在时）：对话存在主进程，这里收 ask:event 画；返回的和 askPanel 一样
 * （update、load 不用：消息从 ask:chat 拿、事件自己收）
 */
function agentPanel(host, env) {
  const live = host.mode === 'live'
  const root = document.createElement('div')
  root.className = `ask-body mc-ask reading-ai mc-agent${live ? '' : ' is-after'}`
  let st = { v: 0, msgs: [], older: [], replies: null, linked: false, label: '', ready: true, reason: '', busy: false, live: null, quote: null, eng: null }
  const subs = new Set()
  const set = (patch) => {
    st = { ...st, ...patch, v: st.v + 1 }
    for (const f of [...subs]) f()
  }
  const sid = () => host.sessionId()
  const store = {
    root,
    alive: true,
    get: () => st,
    sub: (f) => (subs.add(f), () => void subs.delete(f)),
    set,
    setQuote: (quote) => set({ quote }),
    setReady: (ready, reason = '') => set({ ready, reason }),
    focus: () => {},
    follow: () => {},
    submit: async () => {},
    markReverted: (id) => set({ msgs: st.msgs.map((m) => (m.id === id && m.change ? { ...m, change: { ...m.change, reverted: true } } : m)) }),
    newChat: async () => apply(await env.call('askNew', sid())),
    switchOlder: async (id) => apply(await env.call('askSwitch', sid(), id)),
  }
  const apply = (r) => {
    if (!store.alive || env.failed(r) || !r) return
    set({ msgs: r.msgs, older: r.older, replies: r.replies, linked: r.linked, label: r.label, busy: r.busy, ...(r.busy ? {} : { live: null }) })
    requestAnimationFrame(() => store.follow())
  }
  const reload = async () => {
    if (!sid()) return
    const [chat, eng, ok] = await Promise.all([env.call('askChat', sid()), env.call('askEngines', sid()), env.call('askStatus', sid())])
    apply(chat)
    if (!env.failed(eng) && eng) set({ eng })
    if (!env.failed(ok) && ok) set({ ready: ok.ready !== false, reason: ok.reason ?? '' })
  }
  // 主进程一路发来的：你问的那句、字、步骤、要点头、答完
  const off = env.subscribe('ask:event', (e) => {
    if (!store.alive || e?.sessionId !== sid()) return
    const L = st.live ?? { text: '', steps: [], ask: null }
    if (e.type === 'user') set({ msgs: [...st.msgs.filter((m) => !m.old), e.msg], busy: true, live: L })
    else if (e.type === 'text') set({ live: { ...L, text: L.text + e.delta } })
    else if (e.type === 'step') {
      const i = L.steps.findIndex((x) => x.id === e.step.id)
      const steps = i < 0 ? [...L.steps, e.step] : L.steps.map((x, k) => (k === i ? e.step : x))
      set({ live: { ...L, steps } })
    } else if (e.type === 'ask') set({ live: { ...L, ask: e.ask } })
    else if (e.type === 'asked') set({ live: { ...L, ask: L.ask?.id === e.id ? null : L.ask } })
    else if (e.type === 'done') {
      set({ msgs: e.msg.id === -1 ? [...st.msgs, e.msg] : [...st.msgs.filter((m) => m.id !== e.msg.id), e.msg], busy: false, live: null })
      if (root.offsetParent === null) host.onSeen?.()
    }
    store.follow()
  })
  const offPrefs = env.subscribe('ask:prefs', () => void env.call('askEngines', sid()).then((eng) => !env.failed(eng) && eng && set({ eng })))
  setAgentHost(env, sid)
  // 回答里的时间点（〔14:32〕）：点了回到那句字幕
  root.addEventListener('click', (e) => {
    const b = e.target.closest?.('.mc-cite')
    if (!b) return
    const seg = segAtLabel(b.dataset.t, { live, base: host.base(), segs: host.segs?.() ?? [] })
    if (seg) host.jump(seg.id)
    else env.toast({ title: env.t('这一句不在这一页的字幕里'), type: 'info' })
  })
  root.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('[data-tip]')
    if (el && !el.title) el.title = el.dataset.tip
  })
  const reactRoot = createRoot(root)
  flushSync(() => reactRoot.render(<AgentPanel store={store} host={host} env={env} />))
  void reload()

  return {
    root,
    update: () => {},
    load: () => void reload(),
    refreshStatus: () => void reload(),
    quote: (q) => {
      const seg = q ? host.seg(q.segId) : null
      const sentence = Number.isInteger(q?.sen) ? seg?.sentences?.[q.sen]?.text : ''
      store.setQuote(q ? { segId: q.segId, at: seg?.startedAt, sen: Number.isInteger(q.sen) ? q.sen : undefined, sel: q.sel || '', text: q.text || sentence || seg?.text || '' } : null)
      requestAnimationFrame(() => store.focus())
    },
    focus: () => store.focus(),
    scrollEnd: () => requestAnimationFrame(() => store.follow()),
    busy: () => (st.busy ? 'agent' : null),
    count: () => st.msgs.filter((m) => m.role === 'user').length,
    destroy: () => {
      store.alive = false
      off?.()
      offPrefs?.()
      setTimeout(() => reactRoot.unmount(), 0)
    },
  }
}

window.mcChat = { askPanel, linkTimes, familyIcons: { 'canvas-notes': canvasNotesIcon } }
