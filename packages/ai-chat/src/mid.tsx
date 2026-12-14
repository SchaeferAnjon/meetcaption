/**
 * AI 干活时立即发送的那一句（task-irkps，设计页「AI 插话」方向 A，原型 proto-a.html 的 .um-wrap.mid）：
 * 插在这一问回答的步骤中间、发出那一刻正在做的那一步后面，靠右，同问的那句的泡（.um）；AI 还没读到时泡只留描边、下面「发送中」转圈，
 * 读到以后泡变实、下面「第 N 步后」。AI 对话、旁支、读 PDF、ParaRead 共用；跟着对话存下来，重开照样看得到。
 * 第几步按回答里的步骤行数：发出时记一次（先排在那一步后面），读到时按那时做完的步骤数再记一次。
 */
import type { ReactNode } from 'react'
import { Icon, useUi } from './context'
import { MatMsg } from './composer'
import type { Material } from './materials'
import './turns.css'
import './mid.css'

export interface Mid {
  /** 发给主进程的编号（读到、退回按它认） */
  id: string
  text: string
  /** 排在第几步后面（发出时是正在做的那一步，读到时换成那时做完的步数） */
  after: number
  /** AI 读到了 */
  seen?: boolean
  /** 带的引用、图（task-irkps 第二轮）：字里的 ①② 是它们的位置，画法同问的那句（MatMsg） */
  mats?: Material[]
}

let seq = 0
/** 发出去的这一句：排在现在的步骤后面 */
export const newMid = (text: string, steps: number, mats?: readonly Material[]): Mid => ({ id: `mid-${Date.now().toString(36)}-${++seq}`, text, after: steps, seen: false, ...(mats?.length ? { mats: [...mats] } : {}) })

/**
 * 带着这几块材料能不能立即发送：引用（字）都能；有图只在 images 为 true（这家能收图，canInterjectImages）时能，不然只能排队
 */
export const midSendable = (mats: readonly Material[], images: boolean) => images || !mats.some((m) => m.kind === 'image')

/** 读到了：泡变实，「第 N 步后」按这时的步数 */
export const midSeen = (mids: readonly Mid[] | undefined, id: string, steps: number): Mid[] | undefined => mids?.map((m) => (m.id === id && !m.seen ? { ...m, seen: true, after: steps } : m))

/** 这一问答完：交出去了、没回报读到的（OpenCode 最后一步那种）算读到了；pending 的里头还没交出去的，已经由 mid-back 拿走了 */
export const midsDone = (mids: readonly Mid[] | undefined, steps: number): Mid[] | undefined => mids?.map((m) => (m.seen ? m : { ...m, seen: true, after: Math.max(m.after, steps) }))

export function MidAsk({ m }: { m: Mid }) {
  const { t } = useUi()
  return (
    <div className={'um-wrap mid' + (m.seen ? '' : ' pending')} data-testid="ai-mid">
      {m.mats?.length ? <MatMsg text={m.text} mats={m.mats} /> : <div className="um">{m.text}</div>}
      <div className="midcap" data-testid="ai-mid-cap">
        {m.seen ? <Icon name="insert" size={12} /> : <Icon name="loading" size={12} className="spin" />}
        <span>{!m.seen ? t('发送中') : m.after > 0 ? t('第 {n} 步后', { n: m.after }) : t('第 1 步前')}</span>
      </div>
    </div>
  )
}

/** 步骤行和插进来的几句排在一起：after 是 k 的排在第 k 行后面（0 的在最前，比步骤多的在最后） */
export function withMids<S>(steps: readonly S[] | undefined, mids: readonly Mid[] | undefined, row: (s: S, i: number) => ReactNode): ReactNode[] {
  const list = steps ?? []
  if (!mids?.length) return list.map(row)
  const out: ReactNode[] = []
  const at = (k: number) => {
    for (const m of mids) if (Math.min(m.after, list.length) === k) out.push(<MidAsk key={m.id} m={m} />)
  }
  at(0)
  list.forEach((s, i) => {
    out.push(row(s, i))
    at(i + 1)
  })
  return out
}
