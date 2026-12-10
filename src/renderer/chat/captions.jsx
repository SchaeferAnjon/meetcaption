// 字幕上下文（MeetCaption 自己的，照画布笔记的样子交给 @cn/ai-chat 的组件画）：问的是哪一句字幕、引用以后的现成问法、回答依据的时间点。
// 点引用的那句、点依据里的时间都回到那句字幕（host.jump）；字幕段已经不在实时记录里（早先的）就用回答里记下的时间。

/** 一个时间点在这一页上怎么写：实时页写钟点，会后写离开始多久 */
const timeOf = (ms, { host, env, live }) => (ms == null ? '' : live ? env.fmtTime(ms) : env.fmtOffset(ms - host.base()))

/** 引用的那句字幕前面写什么：「11:12 对方」 */
export function quoteLabel(q, ctx) {
  const { host, env, kind } = ctx
  const s = host.seg(q.segId)
  const when = timeOf(s?.startedAt ?? q.at, ctx)
  return when ? env.t('{0} {1}', when, env.whoLabel(s ? env.segWho(s) : 'other', kind)) : ''
}

/**
 * 每一问上面那一行小字（照画布笔记读 PDF 一串对话头上「现在 · 第2页」）：什么时候问的 · 引用的是谁哪一句。
 * 引用的那句和问的是同一分钟就不再写一遍时间：「15:56 · 对方」，不是同一分钟写「15:58 · 对方 15:56」
 */
export function askLine(asked, q, ctx) {
  if (!q) return asked
  const { host, env, kind } = ctx
  const s = host.seg(q.segId)
  const said = timeOf(s?.startedAt ?? q.at, ctx)
  const who = env.whoLabel(s ? env.segWho(s) : 'other', kind)
  return said && said !== asked ? `${asked} · ${env.t('{0} {1}', who, said)}` : `${asked} · ${who}`
}

/** 引用的那句的字：选的几个词，没选就是整句 */
export const quoteText = (q, host) => q.sel || q.text || host.seg(q.segId)?.text || ''

/** 输入框顶上那一张（AiInput 的 lead，画布笔记读 PDF 待问那一块的样子）：引用的那句；点它回到那句，× 不引用了 */
export function quoteLead(q, ctx, onRemove) {
  const { host, env } = ctx
  return {
    label: quoteLabel(q, ctx) || env.t('引用的字幕'),
    quote: q.sel || q.text || '',
    alt: '',
    removeLabel: env.t('不引用这句'),
    onRemove,
    onOpen: () => host.jump(q.segId, q.sen),
  }
}

/** 引用以后给几个现成的问法（输入框上面那一排 QuickRow），点一下就问，不用打字 */
export function quoteAsks(q, { words, env }) {
  const sel = q.sel && q.sel !== q.text ? (q.sel.length > 22 ? `${q.sel.slice(0, 22)}…` : q.sel) : ''
  return sel ? [env.t('「{0}」是什么？', sel), env.t('它在这里是什么意思？'), words.relate] : [env.t('这句什么意思？'), env.t('解释里面的术语'), words.why]
}

/**
 * 回答下面的「依据」交给回答下面那排（AnswerBar）：字幕的时间、笔记的小节、截图、课件页、搜到的网页，头一个是一颗按钮（acts，跟在「拷贝」后面），
 * 别的进 ⋯（menu）：按钮多了这一排挤成只剩图标，几个时间就认不出了。同一个时间只出一次（一分钟里引了好几句合成一颗，悬停看这几句）。点了的行为照旧
 */
export function sourceActs(list, ctx) {
  const { host, env, words } = ctx
  const out = []
  const byLabel = new Map()
  for (const s of list ?? []) {
    if (s.type === 'seg') {
      const seg = host.seg(s.id)
      const when = timeOf(seg?.startedAt ?? s.at, ctx)
      if (!when) continue
      const sen = (seg?.sentences ?? []).map((x) => x.text).join(' ') || seg?.text || ''
      const tr = (seg?.sentences ?? []).map((x) => x.tr).filter(Boolean).join(' ')
      const tip = [words.srcTitle(when), sen, tr].filter(Boolean).join('\n')
      const had = byLabel.get(when)
      if (had) {
        had.tip += `\n\n${tip}`
        continue
      }
      const item = { id: `seg-${s.id}`, icon: 'clock', label: when, tip, onClick: () => host.jump(s.id) }
      byLabel.set(when, item)
      out.push(item)
    } else if (s.type === 'note') {
      const title = String(host.notes?.()?.sections?.[s.n]?.title ?? '').replace(/（.*$/, '')
      out.push({ id: `note-${s.n}`, icon: 'notebook-pen', label: title ? env.t('笔记 · {0}', title) : env.t('笔记'), onClick: () => host.openNote(s.n) })
    } else if (s.type === 'slide') {
      out.push({ id: `slide-${s.file}`, icon: 'camera', label: env.t('截图 {0}', timeOf(s.at, ctx)), onClick: () => host.openSlide(s.file, s.at) })
    } else if (s.type === 'web') {
      // 搜到的网页：点一下用系统浏览器打开（主进程只放行 https）
      out.push({ id: `web-${s.url}`, icon: 'globe', label: s.site || s.url, tip: [s.title, s.url].filter(Boolean).join('\n'), onClick: () => env.call('openExternal', s.url) })
    } else if (s.type === 'page') {
      const label = env.t('课件 p.{0}', s.n)
      out.push({ id: `page-${s.matId}-${s.n}`, icon: 'presentation', label, ...(s.name ? { tip: s.name } : {}), onClick: () => host.openPage(s.matId, s.n, label) })
    }
  }
  const tag = (x) => ({ ...x, tip: x.tip ? `${env.t('依据')} · ${x.tip}` : env.t('依据') })
  return { acts: out.slice(0, 1).map(tag), menu: out.slice(1).map(tag) }
}
