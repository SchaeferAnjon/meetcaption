/**
 * 出错兜底的公共部分（task-pyb39 画布笔记先有，task-h0ybb 起 ParaRead 同一套）：
 * React 渲染里一抛错，没有 ErrorBoundary 时整棵树卸掉，窗口只剩红黄绿三个按钮（毛玻璃窗口还透出后面一团模糊的灰）。
 * - Catch：错误边界，接住以后交给 fallback 画出错页 / 出错卡，并报给宿主（setCrashReporter）记进日志。
 * - rootErrors：createRoot 的出错回调，没被 Catch 接住的（别的边界、可恢复的）也带组件栈报上去。
 * 出错页长什么样、字怎么写、报到哪由各软件自己定（画布笔记 renderer/crash/，ParaRead components/Crash.tsx）。
 */
import { Component, type ErrorInfo, type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { RendererReport } from './crash-report'

export type { RendererReport } from './crash-report'

export interface Caught {
  error: Error
  componentStack: string
}

let reporter: ((r: RendererReport) => void) | null = null
/** 宿主告诉这里怎么把一条报给主进程（画布笔记 window.cnCrash.report，ParaRead window.api.crashReport） */
export function setCrashReporter(f: (r: RendererReport) => void) {
  reporter = f
}
export function reportCrash(r: RendererReport) {
  try {
    reporter?.(r)
  } catch {
    // 报日志本身出错不能再抛：这里就是兜底
  }
}

export class Catch extends Component<{ area: string; fallback(c: Caught, reset: () => void): ReactNode; children: ReactNode }, { caught: Caught | null }> {
  state: { caught: Caught | null } = { caught: null }

  static getDerivedStateFromError(error: unknown) {
    return { caught: { error: error instanceof Error ? error : new Error(String(error)), componentStack: '' } }
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    const e = error instanceof Error ? error : new Error(String(error))
    const componentStack = info.componentStack ?? ''
    this.setState({ caught: { error: e, componentStack } })
    reportCrash({ kind: 'render', area: this.props.area, message: `${e.name}: ${e.message}`, stack: e.stack, componentStack })
  }

  reset = () => this.setState({ caught: null })

  render() {
    return this.state.caught ? this.props.fallback(this.state.caught, this.reset) : this.props.children
  }
}

/** 拷出去、展开看的那段：哪一块 + 错误 + 堆栈 + 组件（组件只留前 12 层，够认出是哪个）；where、comps 是宿主那一种语言的「出错的地方：」「组件：」 */
export function crashSummary(area: string, c: Caught, words: { where: string; comps: string } = { where: '出错的地方：', comps: '组件：' }) {
  const stack = c.error.stack && c.error.stack.includes(c.error.message) ? c.error.stack : `${c.error.name}: ${c.error.message}\n${c.error.stack ?? ''}`
  const comps = c.componentStack.trim().split('\n').slice(0, 12).map((l) => l.trim()).join('\n')
  return [`${words.where}${area}`, stack.trim(), comps ? `${words.comps}\n${comps}` : ''].filter(Boolean).join('\n\n')
}

const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)))

function send(kind: RendererReport['kind'], area: string, error: unknown, componentStack?: string) {
  const e = asError(error)
  // React 自己包的错误（并发渲染失败后同步重来）真正的原因在 cause 里
  const cause = e.cause instanceof Error ? `\n原因：${e.cause.name}: ${e.cause.message}\n${e.cause.stack ?? ''}` : ''
  // 不再 console.error：主进程会把控制台的错误再记一遍，同一个错误记两行
  reportCrash({ kind, area, message: `${e.name}: ${e.message}`, stack: `${e.stack ?? ''}${cause}`, componentStack })
}

/** createRoot 的第二个参数：React 根的出错回调都报上去，带组件栈；Catch 接住的已经由它报过（带哪一块），这里不重复记 */
export function rootErrors(area: string) {
  return {
    onUncaughtError: (error: unknown, info: { componentStack?: string }) => send('uncaught', area, error, info.componentStack),
    onCaughtError: (error: unknown, info: { componentStack?: string; errorBoundary?: unknown }) => {
      if (info.errorBoundary instanceof Catch) return
      send('caught', area, error, info.componentStack)
    },
    onRecoverableError: (error: unknown, info: ErrorInfo) => send('recoverable', area, error, info.componentStack ?? undefined),
  }
}

const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))

/** 没接住的异常、没人接的 Promise 失败都记一笔（不改原来的行为：控制台照样有） */
export function watchGlobalErrors() {
  window.addEventListener('error', (e) => {
    const err = e.error as unknown
    reportCrash({ kind: 'error', message: err ? errText(err) : e.message, stack: err instanceof Error ? err.stack : `${e.filename}:${e.lineno}:${e.colno}` })
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as unknown
    reportCrash({ kind: 'rejection', message: errText(r), stack: r instanceof Error ? r.stack : undefined })
  })
}

// ---------- 测试模式：往某一块注入一个渲染时抛的错（宿主只在测试模式下把 armTestCrash 挂到 window 上） ----------
// how：'throw' 渲染时直接抛；'loop' 每次画完都 setState（无限更新，React 报 #185「更新嵌套太深」，画布笔记 0.5.10、ParaRead 0.2.7 用户那台都是它）
export type TestCrashHow = 'throw' | 'loop'
const armed = new Map<string, TestCrashHow>()
const subs = new Set<() => void>()
let ver = 0
const subscribe = (f: () => void) => (subs.add(f), () => subs.delete(f))
const snapshot = () => ver

/** 点名一块（on=false 取消）：那一块里的 Boom 下一次渲染就抛 */
export function armTestCrash(area: string, on: boolean | TestCrashHow = true) {
  if (on) armed.set(area, on === true ? 'throw' : on)
  else armed.delete(area)
  ver++
  for (const f of subs) f()
}

/** 放在每块兜底里面：测试模式下这一块被点名了就在渲染时抛错 */
export function Boom({ area }: { area: string }) {
  useSyncExternalStore(subscribe, snapshot)
  const how = armed.get(area)
  if (how === 'throw') throw new Error(`测试注入的渲染错误：${area}`)
  return how === 'loop' ? <Loop /> : null
}

function Loop() {
  const [n, setN] = useState(0)
  useLayoutEffect(() => setN(n + 1), [n])
  return null
}
