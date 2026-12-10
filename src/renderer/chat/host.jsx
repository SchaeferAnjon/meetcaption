// MeetCaption 交给 @cn/ai-chat 的宿主（2026-11-25 问 AI 换共用对话框）：文案走 MeetCaption 的八种语言 t()（组件里写 {name}，这里按名字填），
// 图标照 ICON_NAMES 对到 MeetCaption 自己的 Lucide 子集（shared/icons.js），样子用 MeetCaption 的 tokens.css。
// 问 AI 的 AI 在设置里定（会员或自带 Key），对话里不换家、不全能、不收图：ChatHost 里那几样交空的。
import { useLayoutEffect, useRef } from 'react'
import { setI18n } from '@cn/ai-engines/shared'
import { setAiChatHost } from '@cn/ai-chat/context'
import { linkTimes } from './times.js'

/** 共用组件用到的图标名（Codicons 的叫法）→ MeetCaption 的图标名；没对上的不画 */
const ICONS = {
  add: 'plus',
  ai: 'sparkles',
  'arrow-down': 'arrow-down',
  'arrow-swap': 'refresh-cw',
  'arrow-up': 'arrow-up',
  check: 'check',
  'chevron-down': 'chevron-down',
  'chevron-right': 'chevron-right',
  chip: 'sparkles',
  close: 'x',
  comment: 'message-square-text',
  'comment-discussion': 'message-square-text',
  copy: 'copy',
  discard: 'refresh-cw',
  edit: 'pencil',
  ellipsis: 'ellipsis',
  error: 'circle-alert',
  'file-code': 'code',
  'file-media': 'image',
  'file-pdf': 'file-text',
  'file-text': 'file-text',
  'git-compare': 'list-tree',
  globe: 'globe',
  layout: 'list-tree',
  loading: 'loader-circle',
  note: 'notebook-pen',
  play: 'play',
  'primitive-square': 'square',
  question: 'message-circle-question',
  quote: 'corner-down-left',
  refresh: 'refresh-cw',
  reply: 'corner-down-left',
  settings: 'settings',
  'settings-gear': 'settings',
  terminal: 'code',
}

const fill = (s, p) => (p ? s.replace(/\{(\w+)\}/g, (m, k) => (k in p && p[k] != null ? String(p[k]) : m)) : s)

/** 回答正文：MeetCaption 自己的 Markdown 和 KaTeX（core.js 的 renderMarkdown，公式先换占位符再交给 marked）；包在 .cn-md 里，样子和画布笔记的回答正文一样（@cn/ai-chat/chat.css） */
function Markdown({ text, env }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    if (!ref.current) return
    // 回答里的单个换行照画布笔记算换行（marked 的 breaks）
    env.renderMarkdown(ref.current, text, { breaks: true })
    // 借画布笔记的 agent 那一套：回答里的〔14:32〕画成能点的时间（点了回到那句字幕，chat/index.jsx 接点击）
    linkTimes(ref.current)
  }, [text, env])
  return <div ref={ref} className="cn-md" />
}

/** 借画布笔记的 agent 那一套：引擎菜单问哪一场（最后画的那个面板的） */
const agent = { sid: null }
export function setAgentHost(env, sid) {
  agent.sid = sid
}

/**
 * env：MeetCaption 普通脚本那边交过来的（control/ask.js 的 chatEnv）：t、iconSvg、iconEl、renderMarkdown、copy、aiSettings。
 * 第一次画之前交一次。
 */
export function installHost(env) {
  const t = (key, p) => fill(env.t(key), p)
  setI18n({ t, list: (items) => items.join(env.t('、')) })
  const icon = (name, o = {}) => {
    const n = ICONS[name] ?? name
    const svg = env.iconSvg(n, o.size ?? 16)
    if (!svg) return null
    const spin = name === 'loading' || /\bspin\b/.test(o.className ?? '')
    return <span className={['mc-ic', 'ci', o.className, spin ? 'spin' : ''].filter(Boolean).join(' ')} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
  }
  const ui = {
    t,
    icon,
    iconEl: (name, size) => env.iconEl(ICONS[name] ?? name, size),
    isKey: () => false,
    keyLabel: () => null,
    // MeetCaption 自己那一家（会员 / 设置里那家 Key）在引擎菜单里的标志
    engineLogo: (id, size) => (id === 'meetcaption' ? icon('sparkles', { size }) : icon('terminal', { size })),
  }
  // 引擎那一摊：借画布笔记的 agent 那一套在时问主进程（ask:engines，谁来答记在 MeetCaption 的设置里），不在时交空的（以前那一套，AI 在设置里定）
  const chat = {
    aiEngines: async () => {
      const sid = agent.sid?.()
      const r = sid ? await env.call('askEngines', sid) : null
      if (!r || env.failed(r)) return { engines: [], chat: { engine: 'meetcaption' }, omni: false, none: false, intro: { ai: true } }
      return { engines: r.list, chat: r.pick, omni: r.omni, none: r.none, intro: { ai: true } }
    },
    onAiPrefsChanged: (cb) => env.subscribe?.('ask:prefs', cb) ?? (() => {}),
    aiSetEngine: (id) => void env.call('askSetPick', { engine: id }),
    aiSetOmni: async (on) => void (await env.call('askSetOmni', on)),
    // 输入框不收图（AiInput images={false}），下面两样不会被叫到
    aiPaste: async () => '',
    aiPickImages: async () => [],
    pastedUrl: () => '',
    renderMarkdown: (text) => <Markdown text={text} env={env} />,
    plainAnswer: (text) => text,
    copy: (text) => env.copy(text),
    openAiSettings: () => env.aiSettings(),
    // MeetCaption 的出错原话本来就是人话（class/ask.js 的 chineseError）：照写，能再问一次
    aiErrorView: (raw) => {
      const line = String(raw ?? '').trim().split('\n')[0] ?? ''
      return { code: 'other', title: line || t('没答完'), acts: ['retry'], raw: String(raw).includes('\n') ? raw : null }
    },
  }
  setAiChatHost(ui, chat)
  return { t }
}
