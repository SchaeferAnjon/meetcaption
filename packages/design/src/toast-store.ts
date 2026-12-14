/**
 * 全家族的弹出提示（2026-12-10 用户定，偏好「提示弹在左栏底部」，task-ga8e5）：会自己消失或点一下就关的提示
 * （已保存、已关闭「…」· 撤销、记进了《…》、失败、冲突）一律弹在左栏最下面，几条往上叠。
 * 这一份只管有哪几条、谁先谁后、多久收起（不依赖 React 和 DOM，单测 packages/design/test/toast-store.test.ts）；
 * 画出来和摆在哪是 toast.tsx。规范见 DESIGN.md「组件 › 弹出提示」、DESIGN.v3.md 1.11。
 */

export type ToastTone = 'ok' | 'error' | 'warn' | 'info' | 'none'

export interface ToastAction<Icon extends string = string> {
  label: string
  /** Codicons 的名字 */
  icon?: Icon
  /** 换成一张图（别的软件的彩色 App 图标，「在画布笔记打开」用画布笔记的，task-a7qv9）：图的地址，14 像素 */
  img?: string
  /** 主按钮（实心底）；一条提示里最多一颗 */
  primary?: boolean
  run(): void
  /** 点了以后提示留着（默认点了就收起） */
  stay?: boolean
  /** 正忙着（撤销还没做完）：灰着点不了 */
  disabled?: boolean
  testId?: string
  className?: string
  /** 悬停提示、快捷键（data-tip、data-key 这类），原样挂在按钮上 */
  attrs?: Record<string, string | undefined>
}

export interface ToastSpec<Node = unknown, Icon extends string = string> {
  /** 同一个 key 只留一条：新的盖掉旧的（同一处来的提示） */
  key?: string
  tone?: ToastTone
  /** 不写照 tone 给（ok 对勾、error 叉、warn 三角、info 圆 i）；null 不要图标 */
  icon?: Icon | null
  /** 主句 */
  text: Node
  /** 主句的纯文字（text 不是字符串时给）：读屏、悬停看全文、认「是不是换了一句」 */
  full?: string
  /** 第二行灰字 */
  sub?: Node
  /** 一到两颗按钮（撤销、打开、转换 / 不用）；放不下同一行时折到主句下面 */
  actions?: readonly ToastAction<Icon>[]
  /** 多久自己收起（毫秒）。不写：没按钮 5000，有按钮 8000；0：不自己收起（自己计时的地方，或要用户点的：那时给 close） */
  ms?: number
  /** 右上角的 ×（不自己收起、又没有按钮能关它的给上） */
  close?: boolean
  /** 同一个 key 再来一次同样的字时也当成新的一条（挪到最下面、重新计时） */
  nonce?: number | string
  testId?: string
  className?: string
  /** 鼠标停在上面 / 移开（自己计时的地方用；这里管的计时停着不走） */
  onHover?(on: boolean): void
  /** 收起了：timeout 到时间、close 点了 ×、action 点了按钮、replace 被同一个 key 的新提示盖掉、owner 拿走的 */
  onClose?(how: 'timeout' | 'close' | 'action' | 'owner'): void
  /** 点主句（被截短时能点开看全文） */
  onTextClick?(el: HTMLElement, cut: boolean): void
}

export interface ToastItem<Node = unknown, Icon extends string = string> extends ToastSpec<Node, Icon> {
  id: string
  /** 越大越新；新的在最下面，旧的往上叠 */
  seq: number
  /** 正在淡出（还画着，没有 testId、不收点击） */
  leaving?: boolean
}

/** 淡出要多久（同 tokens.css 的 --dur）；减少动态时 CSS 里是 0，这里多留这一点没关系 */
export const LEAVE_MS = 150
export const DEFAULT_MS = 5000
export const ACTION_MS = 8000

const msOf = (s: ToastSpec<unknown, string>) => s.ms ?? (s.actions?.length ? ACTION_MS : DEFAULT_MS)
const sigOf = (s: ToastSpec<unknown, string>) => `${typeof s.text === 'string' ? s.text : (s.full ?? '')}\u0000${s.nonce ?? ''}`

type Timer = ReturnType<typeof setTimeout>

export function createToastStore<Node = unknown, Icon extends string = string>() {
  let items: ToastItem<Node, Icon>[] = []
  let seq = 0
  let uid = 0
  const subs = new Set<() => void>()
  const timers = new Map<string, Timer>()
  const paused = new Set<string>()
  const emit = () => {
    items = [...items]
    for (const f of subs) f()
  }
  const clear = (id: string) => {
    const t = timers.get(id)
    if (t !== undefined) clearTimeout(t)
    timers.delete(id)
  }
  const arm = (it: ToastItem<Node, Icon>) => {
    clear(it.id)
    const ms = msOf(it)
    if (!ms || paused.has(it.id)) return
    timers.set(
      it.id,
      setTimeout(() => close(it.id, 'timeout'), ms),
    )
  }
  const find = (idOrKey: string) => items.find((x) => !x.leaving && (x.id === idOrKey || (x.key !== undefined && x.key === idOrKey)))

  function show(spec: ToastSpec<Node, Icon>): string {
    const old = spec.key !== undefined ? find(spec.key) : undefined
    if (old) {
      const fresh = sigOf(old) !== sigOf(spec)
      Object.assign(old, spec)
      // 盖掉以前那一条时没给的项要清掉（上一句带「撤销」、这一句不带）
      for (const k of ['icon', 'sub', 'actions', 'ms', 'close', 'nonce', 'full', 'tone', 'testId', 'className', 'onHover', 'onClose', 'onTextClick'] as const) if (!(k in spec)) delete old[k]
      if (fresh) {
        old.seq = ++seq
        arm(old)
      }
      emit()
      return old.id
    }
    const it: ToastItem<Node, Icon> = { ...spec, id: `t${++uid}`, seq: ++seq }
    items.push(it)
    arm(it)
    emit()
    return it.id
  }

  function close(idOrKey: string, how: 'timeout' | 'close' | 'action' | 'owner' = 'owner') {
    const it = find(idOrKey)
    if (!it) return
    clear(it.id)
    paused.delete(it.id)
    it.leaving = true
    emit()
    setTimeout(() => {
      items = items.filter((x) => x !== it)
      for (const f of subs) f()
    }, LEAVE_MS)
    if (how !== 'owner') it.onClose?.(how)
  }

  return {
    show,
    close,
    /** 鼠标停在上面：不计时；移开从头再计 */
    hover(id: string, on: boolean) {
      const it = items.find((x) => x.id === id)
      if (!it || it.leaving) return
      if (on) {
        paused.add(id)
        clear(id)
      } else {
        paused.delete(id)
        arm(it)
      }
      it.onHover?.(on)
    },
    /** 从旧到新（画的时候反过来：新的在下面） */
    list: () => items,
    subscribe(f: () => void) {
      subs.add(f)
      return () => void subs.delete(f)
    },
    /** 测试用：全清掉 */
    reset() {
      for (const id of timers.keys()) clear(id)
      paused.clear()
      items = []
      emit()
    },
  }
}

export type ToastStore<Node = unknown, Icon extends string = string> = ReturnType<typeof createToastStore<Node, Icon>>

/** 同一句话只留一条：按钮多的优先，一样多留新的 */
export function dedupe<T extends { seq: number; leaving?: boolean; full?: string; text: unknown; actions?: readonly unknown[] }>(items: readonly T[]): T[] {
  const sig = (it: T) => it.full ?? (typeof it.text === 'string' ? it.text : null)
  const best = new Map<string, T>()
  for (const it of items) {
    const k = sig(it)
    if (it.leaving || k === null) continue
    const cur = best.get(k)
    const n = it.actions?.length ?? 0
    const m = cur?.actions?.length ?? 0
    if (!cur || n > m || (n === m && it.seq > cur.seq)) best.set(k, it)
  }
  return items.filter((it) => {
    const k = sig(it)
    return it.leaving || k === null || best.get(k) === it
  })
}

/** 左栏、它底下那一行、图标栏、底栏量出来的位置（窗口坐标） */
export interface ToastRects {
  /** 左栏；收起了是 null */
  side: { left: number; top: number; width: number; bottom: number } | null
  /** 左栏里提示要让开的那一行（「在「文件」中显示」、已选 N 个那一条、底部按钮）最靠上的上沿 */
  floorTop: number | null
  /** 左边图标栏的右沿（没有图标栏是 0） */
  railRight: number
  /** 窗口底栏的上沿（没有底栏是窗口高） */
  barTop: number
  /** 窗口顶上标题栏的下沿（收起时最高叠到这里） */
  titleBottom: number
  /** 左栏上次展开时的宽 */
  lastSideW: number
}

/** 提示那一叠放哪：left、width；bottom 是这一叠下沿的 y，top 是最高能叠到的 y（窗口坐标） */
export interface ToastBox {
  left: number
  width: number
  bottom: number
  top: number
  /** 左栏收起了，贴在窗口左下角 */
  folded: boolean
}

/** 离左栏两边、底下那一行、底栏都是 8（同左栏「已选 N 个」那一条） */
export const TOAST_GAP = 8
/** 左栏没量到过时收起用的宽（画布笔记 B 的左栏默认宽） */
export const TOAST_SIDE_W = 248

/**
 * 展开：左右各让 8，宽跟着左栏；下沿在「在「文件」中显示」那一行（或左栏底部别的按钮）上面 8，没有那一行就在左栏底上面 8；最高叠到左栏顶。
 * 收起（DESIGN.md「组件 › 弹出提示」）：贴着图标栏右边、底栏上面 8，宽和上次展开的左栏一样（最宽不过窗口一半）。
 */
export function toastBox(r: ToastRects, winW: number): ToastBox {
  if (r.side) {
    const bottom = Math.min(r.floorTop ?? Infinity, r.side.bottom) - TOAST_GAP
    return { left: r.side.left + TOAST_GAP, width: Math.max(0, r.side.width - 2 * TOAST_GAP), bottom, top: r.side.top + TOAST_GAP, folded: false }
  }
  const w = Math.min(r.lastSideW || TOAST_SIDE_W, Math.max(200, winW / 2))
  return { left: r.railRight + TOAST_GAP, width: Math.max(0, w - 2 * TOAST_GAP), bottom: r.barTop - TOAST_GAP, top: r.titleBottom + TOAST_GAP, folded: true }
}
