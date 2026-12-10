// 回答里的时间点（课堂工具和提示词要 AI 写成〔14:32〕，main/class/askTools.js 的 classRules）：画成一颗能点的小按钮，点了回到那句字幕。
// 课上是钟点（14:32），下课后是开始后多久（05:12、1:05:12），照字幕里 [ ] 的写法。

const CITE = /〔(\d{1,2}:\d{2}(?::\d{2})?)〕/g
const HAS = /〔\d{1,2}:\d{2}(?::\d{2})?〕/

/** 画好的回答正文里，把〔14:32〕换成按钮（代码块里的不动） */
export function linkTimes(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (HAS.test(n.nodeValue ?? '') && !n.parentElement?.closest('code, pre, .mc-cite') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  })
  const hits = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) hits.push(n)
  for (const n of hits) {
    const text = n.nodeValue
    const frag = document.createDocumentFragment()
    let at = 0
    for (const m of text.matchAll(CITE)) {
      if (m.index > at) frag.append(text.slice(at, m.index))
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'mc-cite num'
      b.dataset.t = m[1]
      b.dataset.part = '回答里的时间点'
      b.title = '回到这句字幕'
      b.textContent = m[1]
      at = m.index + m[0].length
      // 紧跟的标点（。，、；）和时间点包在一起，不让标点单独折到下一行
      const p = /^[。，、；：！？.,;:!?）)」]+/.exec(text.slice(at))?.[0] ?? ''
      if (p) {
        const w = document.createElement('span')
        w.className = 'mc-cite-wrap'
        w.append(b, p)
        frag.append(w)
        at += p.length
      } else frag.append(b)
    }
    if (at < text.length) frag.append(text.slice(at))
    n.replaceWith(frag)
  }
}

/** 时间点 → 毫秒（课上是这一天的钟点，课后是开始后多久） */
export function labelTime(label, { live, base }) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(label ?? ''))
  if (!m) return null
  const [a, b, c] = [Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null]
  if (!live) return base + (c == null ? a * 60 + b : a * 3600 + b * 60 + c) * 1000
  const d = new Date(base)
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), a, b, c ?? 0).getTime()
  return t < base - 12 * 3600_000 ? t + 24 * 3600_000 : t
}

/**
 * 时间点对哪一句字幕：钟点只到分钟时，这一分钟里第一句；到秒时离得最近的那句。segs 是这一页的字幕段（有 id、startedAt）
 */
export function segAtLabel(label, { live, base, segs }) {
  const t = labelTime(label, { live, base })
  if (t == null) return null
  const list = [...segs].filter((s) => s?.startedAt != null).sort((x, y) => x.startedAt - y.startedAt)
  if (!list.length) return null
  const minute = live && String(label).split(':').length === 2
  if (minute) {
    const hit = list.find((s) => s.startedAt >= t && s.startedAt < t + 60_000)
    if (hit) return hit
  }
  let best = list[0]
  for (const s of list) if (Math.abs(s.startedAt - t) < Math.abs(best.startedAt - t)) best = s
  return Math.abs(best.startedAt - t) <= 5 * 60_000 ? best : null
}
