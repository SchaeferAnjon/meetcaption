/**
 * 界面出错报给主进程的那一条，和主进程把它写成日志的写法（task-pyb39 画布笔记先有，task-h0ybb 起 ParaRead 同一套）。
 * 不碰 DOM、不碰 Electron：主进程、预加载、界面都能引。
 */

/** 界面报给主进程记进 main.log 的一条：只有类型、哪一块、错误、堆栈，不带笔记、论文和网页内容 */
export interface RendererReport {
  /**
   * render：React 渲染时抛错（我们的 ErrorBoundary 接住）；error、rejection：没接住的异常；restore：恢复上次的状态时丢掉了坏数据；
   * uncaught、caught、recoverable：React 根的 onUncaughtError / onCaughtError（别的边界接住的）/ onRecoverableError，带组件栈；
   * ipc：主进程发来的事件，界面的回调里抛错（预加载接住，area 是频道名）
   */
  kind: 'render' | 'error' | 'rejection' | 'restore' | 'uncaught' | 'caught' | 'recoverable' | 'ipc'
  /** 哪一块：window、left、tab:note、ai… */
  area?: string
  message: string
  stack?: string
  componentStack?: string
}

export const REPORT_KINDS: readonly RendererReport['kind'][] = ['render', 'error', 'rejection', 'restore', 'uncaught', 'caught', 'recoverable', 'ipc']

const MAX_TEXT = 4000
const str = (v: unknown, max = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, max) : '')

/** 界面报上来的一条（从 IPC 来，不可信）写成日志的一行：what 是类别（renderer-render…），text 是错误、堆栈、组件栈 */
export function formatReport(r: unknown): { what: string; text: string } | null {
  if (!r || typeof r !== 'object') return null
  const o = r as Record<string, unknown>
  const kind = REPORT_KINDS.includes(o.kind as RendererReport['kind']) ? (o.kind as RendererReport['kind']) : null
  if (!kind) return null
  const area = str(o.area, 80)
  const lines = [`${area ? `[${area}] ` : ''}${str(o.message) || '（没有说明）'}`]
  const stack = str(o.stack)
  if (stack) lines.push(stack)
  const cs = str(o.componentStack)
  if (cs) lines.push(`组件：${cs.trim()}`)
  return { what: `renderer-${kind}`, text: lines.join('\n') }
}
