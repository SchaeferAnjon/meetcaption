/**
 * AI 动手时的流光（画布笔记 DESIGN.v3 2.3，2026-11-21 用户选方向 A 后的 A2：慢一点、一道光、边缘柔化、颜色淡；原型 design/glow/proto-a2.html）。
 * 2026-11-26 从画布笔记 ai-glow.tsx 搬来（画布今日 AI 动手时也亮边，对标清单 U10），画布笔记照旧从 ai-glow.tsx 引。
 * - GlowEdge：被整块改的那一块四条边各画一条细条，一道光沿四边匀速走，7 秒一圈；最外沿最亮，往内容里一层层变淡（静止的遮罩）。
 *   四条边分开画、光只动 transform：每帧只合成四条边，不重画里面。
 * - GlowRing：一样东西自己边上的一圈，同样四条边、往里柔化 12px；一道光沿着这一圈的四边走，也只动 transform。
 * 一秒挪 GLOW_FPS 下；看不见（不在屏幕上、窗口不在前面）时停（runBeams）。
 * 减少动态（prefers-reduced-motion）时不建动画，只有不动的一圈。样子在 glow.css（宿主自己引：import '@cn/design/glow.css'）。
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { isFront, onFront } from './front'

/** 系统设了减少动态 */
export const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** 绕一圈多久（原型 A 是 2.4 秒，用户嫌快；A2 定 7 秒） */
export const GLOW_LOOP = 7000

/**
 * 光一秒挪几下（task-3pz4m 量过）：每一帧都挪时 ProMotion 屏一秒合成 120 帧，GPU 进程一直占 20% 多一个核；
 * 一秒挪 GLOW_FPS 下（steps），一下挪几个像素，光又软又长，看着还是连着走，合成的帧数跟着少（同主题渐变 wall.css 的做法）
 */
export const GLOW_FPS = 30

/** 整块四边那一道光多长：四边总长的 20%（240 到 680） */
export const edgeLen = (P: number) => Math.round(Math.min(Math.max(240, P * 0.2), 680))
/** 一样东西边上那一圈的光多长：一圈的 30%（96 到 480），和以前锥形渐变亮的那一截差不多 */
export const ringLen = (P: number) => Math.round(Math.min(Math.max(96, P * 0.3), 480))

/** 光在四条边里怎么走：光头沿四边匀速走一圈；每条边里那一截光（长 L）只平移。返回每条边的关键帧（纯计算） */
export function edgeFrames(w: number, h: number, len: (P: number) => number = edgeLen): { L: number; frames: Record<'t' | 'r' | 'b' | 'l', Keyframe[]> } {
  const P = 2 * (w + h)
  const L = len(P)
  // 光头走到这条边起点时的路程、边长、平移的轴、光从哪走到哪
  const seg = { t: [0, w, 'X', -L, w], r: [w, h, 'Y', -L, h], b: [w + h, w, 'X', w, -L], l: [2 * w + h, h, 'Y', h, -L] } as const
  const frames = {} as Record<'t' | 'r' | 'b' | 'l', Keyframe[]>
  for (const k of ['t', 'r', 'b', 'l'] as const) {
    const [s0, len, ax, from, to] = seg[k]
    const s1 = s0 + len + L
    const v = (s: number) => from + ((to - from) * (s - s0)) / (len + L)
    // 走出这条边以后停在外面等下一圈；跨过一圈起点的（左边）分两段
    const pts: [number, number][] = s1 <= P ? [[0, from], [s0, from], [s1, to], [P, to]] : [[0, v(P)], [s1 - P, to], [s0, to], [s0, from], [P, v(P)]]
    frames[k] = pts.map(([s, x]) => ({ offset: s / P, transform: `translate${ax}(${Math.round(x * 10) / 10}px)` }))
  }
  return { L, frames }
}

const SIDES = ['t', 'r', 'b', 'l'] as const

/** 一直绕的那种：7 秒一圈，一秒挪 GLOW_FPS 下 */
const LOOP: KeyframeAnimationOptions = { duration: GLOW_LOOP, iterations: Infinity, easing: `steps(${Math.round((GLOW_LOOP / 1000) * GLOW_FPS)})` }

export interface Beams {
  /** 停在原处不再走（整块「停下」） */
  hold(): void
  /** 走快几倍（整块做完收尾 2.4 倍） */
  rate(r: number): void
  stop(): void
}

/**
 * 四条边上那一道光（整块、一圈共用这一份，task-3pz4m）：el 里有 .s-t/.s-r/.s-b/.s-l 四条边，各一个 .beam。
 * - 光头沿四边匀速走：每条边里那一截只平移（transform，合成就能画，不重画里面）。
 * - 大小变了（栏拉宽、问框长高、下面多一排）按新的四边重算，光接着原来的位置走。
 * - 看不见就停：这一块不在屏幕上（藏起来的栏、滚出去了）、窗口不在前面（front.ts）；回来接着走。
 */
export function runBeams(el: HTMLElement, len: (P: number) => number, timing: KeyframeAnimationOptions): Beams {
  let anims: Animation[] = []
  let size = ''
  let held = false
  let speed = 1
  let shown = true
  const sync = () => {
    const go = !held && shown && isFront()
    for (const a of anims) {
      if (!go && a.playState === 'running') a.pause()
      else if (go && a.playState === 'paused') a.play()
    }
  }
  const build = () => {
    const w = el.clientWidth
    const h = el.clientHeight
    if (!w || !h || `${w}x${h}` === size) return
    size = `${w}x${h}`
    const at = Number(anims[0]?.currentTime ?? 0)
    for (const a of anims) a.cancel()
    const { L, frames } = edgeFrames(w, h, len)
    el.style.setProperty('--glow-len', `${L}px`)
    anims = SIDES.map((k) => {
      const a = el.querySelector(`.s-${k} .beam`)!.animate(frames[k], timing)
      a.currentTime = at
      a.playbackRate = speed
      return a
    })
    sync()
  }
  build()
  const ro = new ResizeObserver(build)
  ro.observe(el)
  const io = new IntersectionObserver((es) => {
    shown = es[es.length - 1]!.isIntersecting
    sync()
  })
  io.observe(el)
  const off = onFront(sync)
  return {
    hold() {
      held = true
      sync()
    },
    rate(r) {
      speed = r
      for (const a of anims) a.updatePlaybackRate(r)
    },
    stop() {
      ro.disconnect()
      io.disconnect()
      off()
      for (const a of anims) a.cancel()
      anims = []
    },
  }
}

export type EdgePhase = 'run' | 'halt' | 'end' | 'seal' | 'gone'

/** 整块的四边：run 一道光在走；halt 光停住变灰；end 光加速跑 0.6 秒；seal 整圈亮成一圈；gone 0.6 秒淡掉 */
export function GlowEdge(props: { phase: EdgePhase; halted?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const beams = useRef<Beams | null>(null)
  const phase = useRef(props.phase)
  phase.current = props.phase
  useLayoutEffect(() => {
    const el = root.current
    if (!el || still()) return
    beams.current = runBeams(el, edgeLen, LOOP)
    if (phase.current === 'halt' || props.halted) beams.current.hold()
    return () => {
      beams.current?.stop()
      beams.current = null
    }
  }, [])
  useEffect(() => {
    if (props.phase === 'halt' || props.halted) beams.current?.hold()
    if (props.phase === 'end') beams.current?.rate(2.4)
  }, [props.phase, props.halted])
  return (
    <div ref={root} className={`ai-glow-edge ${props.phase}${props.halted ? ' halt' : ''}`} data-testid="ai-acting" data-phase={props.phase} aria-hidden>
      {SIDES.map((k) => (
        <div key={k} className={`s s-${k}`}>
          <div className="d">
            <i className="base" />
            <i className="beam" />
            <i className="seal" />
            <i className="grey" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** 一圈的四条边和停成一圈那一层（GlowRing、ringElement 同一份） */
const RING_HTML = SIDES.map((k) => `<div class="s s-${k}"><div class="d"><i class="beam"></i></div></div>`).join('') + '<i class="stat"></i>'

/** 不在 React 里的地方（编辑器里那一段下面的小胶囊）用：一圈一直绕的光；start 要在放进页面以后调（按大小定光的长短） */
export function ringElement(): { el: HTMLElement; start(): void; stop(): void } {
  const el = document.createElement('div')
  el.className = 'ai-glow-ring loop'
  el.setAttribute('aria-hidden', 'true')
  el.innerHTML = RING_HTML
  let b: Beams | null = null
  return {
    el,
    start() {
      if (b || still() || !el.isConnected) return
      b = runBeams(el, ringLen, LOOP)
    },
    stop() {
      b?.stop()
      b = null
      el.remove()
    },
  }
}

export type RingMode = 'loop' | 'once' | 'settle' | 'fade'

/**
 * 一样东西自己边上的一圈光：loop 一道光沿着四边一直绕（7 秒一圈）；once 绕一圈（改到这张卡，0.9 秒）；settle 停成一圈；fade 1.2 秒淡掉。
 * 放在那样东西里面（或盖在它上面、同样大小同样圆角），pointer-events: none。
 * 2026-12-12 以前是一个大方块上的锥形渐变绕中心转（rotate）：扁长的框（宽栏里的问框 1000×80）上光扫过长边一下就过去、
 * 上下两条长边同时各露一截，看着是两条彩带、不绕框走（task-3pz4m）；改成和整块同一套四条边平移
 */
export function GlowRing(props: { mode: RingMode; once?: number; className?: string; style?: React.CSSProperties; testid?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const kind = props.mode === 'loop' ? 'loop' : props.mode === 'once' ? 'once' : null
  useLayoutEffect(() => {
    const el = root.current
    if (!el || !kind || still()) return
    const b = runBeams(el, ringLen, kind === 'loop' ? LOOP : { duration: props.once ?? 900, easing: 'cubic-bezier(.3,.8,.25,1)', fill: 'forwards' })
    return () => b.stop()
  }, [kind])
  return (
    <div ref={root} className={`ai-glow-ring ${props.mode}${props.className ? ' ' + props.className : ''}`} style={props.style} data-testid={props.testid} data-mode={props.mode} aria-hidden dangerouslySetInnerHTML={{ __html: RING_HTML }} />
  )
}
