/**
 * AI 对话顶上「看得到」那一行（2026-11-27 用户定，设计 design/seen-strip 方案 2「一句话加状态小图标」，偏好「看得到区精简一行」）：
 * 画布笔记的 AI 对话和边读边问、ParaRead 右栏问答、画布今日 AI 对话共用这一个。
 * - 永远一行：最左一个眼睛图标（代替「看得到」三个字），接着一句在看什么（宿主给的小字「当前」+ 类型图标 + 名字 + 「· 第 1 / 6 页」这类尾巴），
 *   右边一排状态小图标（对勾「全文」、呼吸点「记入」、指针「操作」、@ 几篇……），最右一个小箭头。
 * - 放不下：先截左边名字（至少留 4 个字宽），右边图标还放不下时最后几个收进一颗「+N」。
 * - 悬停看全称（data-tip，画布笔记的提示层认它；ParaRead、画布今日抄进 title）；点眼睛、那一句、「+N」、小箭头就地展开整张单子，再点收起。
 *   有自己动作的图标（「记入」点了打开那篇）点了做它自己的事。
 * - 界面文字照 DESIGN.md「界面文字」：图标 + 名词，个数放在名词后面，不写旁白；宿主交进来的字已经是翻好的。
 * - 最左那一句换了名字（中间换了一篇）：名字淡入一下（系统「减弱动态效果」开着时不动），不弹别的提示。
 * - 展开的单子最后几行是宿主给的动作（actions，画布笔记「切换到《X》的 AI ⌥⌘J」），点了做那件事、单子收起。
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Icon, useUi } from './context'
import './seen.css'

export interface SeenItem {
  /** React 的 key，也是 data-seen（测试、样式认它） */
  key: string
  /** Codicons 的名字；swatch 给了就画一个色块（白板） */
  icon?: string
  swatch?: string
  /** ok：绿色（全文读完）；rec：呼吸点（正在记入）；off：空心点（不记入）；acc：强调色图标 */
  tone?: 'ok' | 'rec' | 'off' | 'acc'
  /** 图标在转（正在读全文） */
  spin?: boolean
  /** 一行里写的字：最左那一句是名字；右边小图标后面的短字（数、「全文」） */
  label?: string
  /** 最左那一句名字后面不截的那一截（「 · 第 1 / 6 页」） */
  tail?: string
  /** 全称：悬停提示、展开后那一行 */
  full: string
  /** 展开后那一行后面淡一点的一截（选中的是哪几篇） */
  sub?: string
  /** 展开后那一行右边的按钮（「打开」「继续记录」） */
  act?: { label: string; run(): void; testid?: string }
  /** 右边小图标点了做的事；没有就和小箭头一样展开 */
  onClick?(): void
  testid?: string
}

/** 展开的单子最后的一行动作：图标 + 动作的字（强调色）+ 右边快捷键 */
export interface SeenAction {
  key: string
  icon: string
  label: string
  /** 「⌥⌘J」，没有就不写 */
  shortcut?: string
  run(): void
  testid?: string
}

/** 展开后那一行、右边小图标前面的图 */
function Lead(p: { it: SeenItem; size: number }) {
  if (p.it.swatch) return <i className="seen-sw" style={{ background: p.it.swatch }} aria-hidden />
  if (p.it.tone === 'rec' || p.it.tone === 'off') return <span className={'seen-ring' + (p.it.tone === 'off' ? ' off' : '')} aria-hidden><i /></span>
  if (!p.it.icon) return null
  return <Icon name={p.it.icon} size={p.size} className={'seen-ic' + (p.it.spin ? ' spin' : '')} />
}

export function SeenStrip(p: {
  /** 最左那一句：在看什么 */
  main: SeenItem
  /** 右边一排状态小图标，排在前面的收得最晚 */
  items: readonly SeenItem[]
  testid?: string
  className?: string
  /** 小箭头前面宿主自己的按钮（ParaRead「加文献」） */
  extra?: ReactNode
  /** 展开的单子最后几行动作 */
  actions?: readonly SeenAction[]
  /**
   * 那一句前面的小字（画布笔记「当前」，task-zd7g3）：头上那一行写对话关联在哪，这一行写中间当前打开的那一篇，前面标一下分得开；
   * 不给不写（ParaRead、画布今日只有这一行）
   */
  lead?: string
}) {
  const { t } = useUi()
  const [open, setOpen] = useState(false)
  const [fold, setFold] = useState(0)
  // 最左那一句换了名字：数一下，名字那一截换个 key 重画、带 fresh 淡入（头一次画不算）
  const [swap, setSwap] = useState({ name: p.main.label, n: 0 })
  if (swap.name !== p.main.label) setSwap({ name: p.main.label, n: swap.n + 1 })
  const row = useRef<HTMLDivElement>(null)
  const keys = p.items.map((x) => `${x.key}:${x.label ?? ''}`).join('|') + `|${p.main.label}|${p.main.tail ?? ''}`

  // 放不下时收几颗：右边图标都摆着量（收起的那几颗不占位但量得到宽），左边名字至少留 4 个字宽
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const fit = () => {
      const fs = parseFloat(getComputedStyle(el).fontSize) || 12
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0
      const main = el.querySelector<HTMLElement>('.seen-main')!
      const nm = main.querySelector<HTMLElement>('.seen-nm')
      // 那一句撑满了剩下的地方（flex: 1），不能拿它现在的宽：量图标、尾巴、间距、左右留白，名字算 4 个字宽（短名字照它自己）
      const ms = getComputedStyle(main)
      const kids = [...main.children]
      const mainMin =
        kids.filter((k) => k !== nm).reduce((s, k) => s + k.getBoundingClientRect().width, 0) +
        (parseFloat(ms.columnGap) || 0) * Math.max(0, kids.length - 1) +
        parseFloat(ms.paddingLeft) +
        parseFloat(ms.paddingRight) +
        Math.min(nm?.scrollWidth ?? 0, 4 * fs)
      const fixed = [...el.querySelectorAll<HTMLElement>('.seen-eye, .seen-extra, .seen-chev')].reduce((s, x) => s + x.offsetWidth + gap, 0)
      const sts = [...el.querySelectorAll<HTMLElement>('.seen-st[data-i]')]
      const ws = sts.map((x) => x.offsetWidth + gap)
      const room = el.clientWidth - fixed - mainMin - gap
      const all = ws.reduce((s, w) => s + w, 0)
      let n = 0
      if (all > room) {
        // 留出「+N」那一颗（22 + 字），从后往前收
        const more = 30 + gap
        let used = all
        n = 0
        while (n < sts.length && used + more > room) used -= ws[sts.length - 1 - n++]!
      }
      setFold((f) => (f === n ? f : n))
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [keys])

  const shown = p.items.length - fold
  const folded = p.items.slice(shown)
  const toggle = () => setOpen((o) => !o)
  const tip = t('上下文')

  return (
    <div className={'seen' + (open ? ' open' : '') + (p.className ? ' ' + p.className : '')} data-testid={p.testid}>
      <div className="seen-row" ref={row}>
        <button className="seen-eye" data-tip={tip} data-side="below" aria-label={tip} aria-expanded={open} onClick={toggle}>
          <Icon name="eye" size={14} />
        </button>
        <button className="seen-main" data-seen={p.main.key} data-testid={p.main.testid} data-tip={p.main.full} data-side="below" aria-label={p.main.full} aria-expanded={open} onClick={toggle}>
          {p.lead && <span className="seen-lead">{p.lead}</span>}
          <Lead it={p.main} size={12} />
          <span key={swap.n} className={'seen-nm' + (swap.n > 0 ? ' fresh' : '')} data-testid={p.testid ? `${p.testid}-name` : undefined}>
            {p.main.label}
          </span>
          {p.main.tail && <span className="seen-tl">{p.main.tail}</span>}
        </button>
        {p.items.map((it, i) => (
          <button
            key={it.key}
            className={'seen-st' + (it.tone ? ' ' + it.tone : '') + (i >= shown ? ' fold' : '')}
            data-i={i}
            data-seen={it.key}
            data-testid={it.testid}
            data-tip={it.full}
            data-side="below"
            aria-label={it.full}
            tabIndex={i >= shown ? -1 : 0}
            aria-hidden={i >= shown || undefined}
            onClick={it.onClick ?? toggle}
          >
            <Lead it={it} size={13} />
            {it.label && <span className="seen-n">{it.label}</span>}
          </button>
        ))}
        {fold > 0 && (
          <button
            className="seen-st seen-more"
            data-testid="seen-more"
            data-tip={t('另有 {n} 项：{names}', { n: fold, names: folded.map((x) => x.full).join('、') })}
            data-side="below"
            aria-label={t('另有 {n} 项', { n: fold })}
            aria-expanded={open}
            onClick={toggle}
          >
            {`+${fold}`}
          </button>
        )}
        {p.extra && <span className="seen-extra">{p.extra}</span>}
        <button className="seen-chev" data-tip={tip} data-side="below" aria-label={tip} aria-expanded={open} onClick={toggle}>
          <Icon name="chevron-down" size={12} />
        </button>
      </div>
      {/* 展开后的整张单子：一直在（收着时不画出来），一行一样写全称 */}
      <ul className="seen-det" data-testid={p.testid ? `${p.testid}-list` : undefined}>
        {[p.main, ...p.items].map((it) => (
          <li key={it.key} data-line={it.key}>
            <Lead it={it} size={12} />
            <span className="seen-lt">
              {/* 全称后面那截「 · 第 1 / 6 页」不在中间折开（「第 1 /」和「6 页」分两行） */}
              {it.tail && it.full.endsWith(it.tail) ? (
                <>
                  {it.full.slice(0, -it.tail.length)}
                  <span className="nw">{it.tail}</span>
                </>
              ) : (
                it.full
              )}
              {it.sub && <i>{` · ${it.sub}`}</i>}
            </span>
            {it.act && (
              <button className="seen-go" data-testid={it.act.testid} onClick={it.act.run}>
                {it.act.label}
              </button>
            )}
          </li>
        ))}
        {p.actions?.map((a) => (
          <li key={a.key} className="seen-act">
            <button
              data-testid={a.testid}
              onClick={() => {
                setOpen(false)
                a.run()
              }}
            >
              <Icon name={a.icon} size={12} className="seen-ic" />
              <span className="seen-lt">{a.label}</span>
              {a.shortcut && <kbd>{a.shortcut}</kbd>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
