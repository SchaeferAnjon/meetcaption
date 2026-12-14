/**
 * 全家族的弹出提示（偏好「提示弹在左栏底部」，task-ga8e5）：画布笔记、画布今日、ParaRead、画布订阅都用这一份。
 * - showToast / closeToast：哪里都能叫（不是 React 画的地方也行，比如微信读书插件）
 * - <Toast …/>：挂着就显示、卸掉就收起，字和按钮跟着 props 变（自己管着「现在说哪句」的地方用）
 * - <ToastHost place={[…]} />：每个窗口挂一个，告诉它左栏是哪个元素、左栏底下要让开哪一行、图标栏和底栏是哪个；
 *   它量着这几样把那一叠摆在左栏最下面，左栏收起时贴窗口左下角（规范 DESIGN.md「组件 › 弹出提示」）。
 * 样子在 toast.css（`@cn/design/toast.css`）。几条以前各写一份的提示（画布笔记底栏那句、视频「记进了」、白板、梦游预览、导入、
 * 微信读书，画布今日、ParaRead、画布订阅各一份）都换成了这一份。
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Codicon, type CodiconName } from './index'
import { createToastStore, dedupe, type ToastAction, type ToastItem, type ToastRects, type ToastSpec, toastBox, type ToastTone } from './toast-store'

export type { ToastTone }
export type ToastActionProps = ToastAction<CodiconName>
export type ToastProps = ToastSpec<ReactNode, CodiconName>
type Item = ToastItem<ReactNode, CodiconName>

const store = createToastStore<ReactNode, CodiconName>()

/** 弹一条；返回它的 id（closeToast 用）。给了 key 的同一个 key 只留最新一条 */
export const showToast = (spec: ToastProps): string => store.show(spec)
/** 收起一条（id 或 key） */
export const closeToast = (idOrKey: string): void => store.close(idOrKey, 'owner')
/** 测试、换库时全清掉 */
export const resetToasts = (): void => store.reset()

let autoKey = 0
/**
 * 挂着就显示，卸掉就收起；props 变了跟着变（字变了当成新的一条，挪到最下面重新计时）。
 * slot：同一处来的只留一条（React 的 key 不传进组件，所以另起一个名字）
 */
export function Toast({ slot, ...props }: Omit<ToastProps, 'key'> & { slot?: string }) {
  const key = useRef(slot ?? `auto${++autoKey}`)
  useLayoutEffect(() => {
    store.show({ ...props, key: key.current })
  })
  useEffect(() => () => store.close(key.current, 'owner'), [])
  return null
}

const ICON: Record<ToastTone, CodiconName | null> = { ok: 'check', error: 'error', warn: 'warning', info: 'info', none: null }

/** 左栏是哪个元素、底下让开哪几样；几组时第一组量得到左栏的算（设置开着时先认设置的左栏），最后一组是软件自己的左栏 */
export interface ToastPlace {
  /** 左栏 */
  side: string
  /** 左栏里提示要让开的（「在「文件」中显示」那一行、「已选 N 个」那一条、左栏底部的按钮）：取看得见的里面最靠上的 */
  floor?: string
  /** 左边图标栏（收起时贴着它的右边） */
  rail?: string
  /** 窗口底栏（收起时在它上面） */
  bar?: string
  /** 标题栏（收起时最高叠到它下面） */
  title?: string
}

const shown = (el: Element | null): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
}

/** 量一组：左栏量不到返回 side: null（收起） */
function measure(p: ToastPlace, lastW: number): ToastRects {
  const side = [...document.querySelectorAll(p.side)].find(shown) ?? null
  const sr = side?.getBoundingClientRect()
  const okSide = sr && sr.width >= 120 ? sr : null
  let floorTop: number | null = null
  if (okSide && p.floor) {
    for (const el of side!.querySelectorAll(p.floor)) {
      if (!shown(el)) continue
      const r = el.getBoundingClientRect()
      // 只认在左栏下半截的（底部那一行、浮在底上的那一条）
      if (r.top > okSide.top + okSide.height / 2) floorTop = Math.min(floorTop ?? Infinity, r.top)
    }
  }
  const rail = p.rail ? [...document.querySelectorAll(p.rail)].find(shown) : null
  const bar = p.bar ? [...document.querySelectorAll(p.bar)].find(shown) : null
  const title = p.title ? [...document.querySelectorAll(p.title)].find(shown) : null
  return {
    side: okSide ? { left: okSide.left, top: okSide.top, width: okSide.width, bottom: okSide.bottom } : null,
    floorTop,
    railRight: rail ? rail.getBoundingClientRect().right : 0,
    barTop: bar ? bar.getBoundingClientRect().top : innerHeight,
    titleBottom: title ? title.getBoundingClientRect().bottom : 0,
    lastSideW: lastW,
  }
}

/** 位置连着这么多帧没变就不再每帧量（约半秒到四分之一秒） */
const IDLE = 30

/**
 * 每个窗口挂一个。place 按先后试：第一组左栏看得见的就用它；都看不见（左栏收起）用最后一组（软件自己的左栏那组）的图标栏、底栏摆在窗口左下角。
 * 有提示的时候每一帧量一次（左栏拖宽、收起展开、底下那一行出现消失都跟着），位置连着 IDLE 帧没变就歇着、有动静再量；没提示不量。
 */
export function ToastHost(props: { place: ToastPlace[]; closeLabel: string }) {
  const items = useSyncExternalStore(store.subscribe, store.list, store.list)
  const host = useRef<HTMLDivElement>(null)
  const lastW = useRef(0)
  const place = useRef(props.place)
  place.current = props.place
  const any = items.length > 0
  // 左栏多宽记着（收起时提示照这个宽）：收起是按一下键、点一下按钮做的，在它们之前量；拖宽、换窗口大小也量
  useEffect(() => {
    const remember = () => {
      const p = place.current.at(-1)
      const side = p ? [...document.querySelectorAll(p.side)].find(shown) : null
      const w = side?.getBoundingClientRect().width ?? 0
      if (w >= 120) lastW.current = w
    }
    remember()
    for (const k of ['pointerdown', 'pointerup', 'keydown'] as const) addEventListener(k, remember, true)
    addEventListener('resize', remember)
    return () => {
      for (const k of ['pointerdown', 'pointerup', 'keydown'] as const) removeEventListener(k, remember, true)
      removeEventListener('resize', remember)
    }
  }, [])
  useLayoutEffect(() => {
    if (!any) return
    let raf = 0
    let sig = ''
    // 一直没变的帧数：连着 IDLE 帧位置都没变就不再每帧量，等有动静（点、按键、拖、窗口变大小、栏收起展开的过渡、提示多了少了）再接着量。
    // 以前有提示时每一帧都量（整页找左栏、量大小），一条不自己消失的提示挂着时 120 Hz 一直在跑（task-3pz4m）
    let still = 0
    const tick = () => {
      raf = 0
      const el = host.current
      let changed = false
      if (el) {
        let rects: ToastRects | null = null
        for (const p of place.current) {
          const m = measure(p, lastW.current)
          if (m.side) {
            rects = m
            break
          }
        }
        rects ??= measure(place.current.at(-1)!, lastW.current)
        if (rects.side) lastW.current = rects.side.width
        const b = toastBox(rects, innerWidth)
        const next = `${b.left}|${b.width}|${b.bottom}|${b.top}|${b.folded}`
        if (next !== sig) {
          sig = next
          changed = true
          el.style.left = `${b.left}px`
          el.style.width = `${b.width}px`
          el.style.bottom = `${innerHeight - b.bottom}px`
          el.style.maxHeight = `${Math.max(0, b.bottom - b.top)}px`
          el.dataset.folded = b.folded ? '1' : ''
        }
        // 叠高了放不下的（最旧的在最上面）藏起来，不出左栏
        const top = b.top
        for (const c of el.children as HTMLCollectionOf<HTMLElement>) {
          const out = c.getBoundingClientRect().top < top - 0.5
          if (c.classList.contains('cut') !== out) {
            c.classList.toggle('cut', out)
            changed = true
          }
        }
      }
      still = changed ? 0 : still + 1
      if (still < IDLE) raf = requestAnimationFrame(tick)
    }
    const wake = () => {
      still = 0
      if (!raf) raf = requestAnimationFrame(tick)
    }
    const kinds = ['pointerdown', 'pointermove', 'pointerup', 'keydown', 'wheel', 'resize', 'transitionrun', 'transitionend', 'animationstart', 'animationend'] as const
    for (const k of kinds) addEventListener(k, wake, true)
    // 页面上加了、拿掉了东西，改了 class / style / hidden（左栏底下那一行出来、提示多一条）：接着量
    const mo = new MutationObserver(wake)
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    tick()
    return () => {
      cancelAnimationFrame(raf)
      for (const k of kinds) removeEventListener(k, wake, true)
      mo.disconnect()
    }
  }, [any])
  if (!any) return null
  // 新的在下面：flex 是 column-reverse，按新到旧排；同一句话两处都说了（白板和软件都报冲突）只画一条，留按钮多的那条
  const list = dedupe(items).sort((a, b) => b.seq - a.seq)
  return createPortal(
    <div ref={host} className="cn-toasts" data-testid="toast-stack">
      {list.map((it) => (
        <Card key={it.id} it={it} closeLabel={props.closeLabel} />
      ))}
    </div>,
    document.body,
  )
}

function Card({ it, closeLabel }: { it: Item; closeLabel: string }) {
  const tone = it.tone ?? 'ok'
  const icon = it.icon === null ? null : (it.icon ?? ICON[tone])
  const x = !!it.close
  const text = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState(false)
  const full = it.full ?? (typeof it.text === 'string' ? it.text : undefined)
  const measureCut = () => {
    const el = text.current
    if (el) setCut(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
  }
  useLayoutEffect(measureCut, [it.text])
  return (
    <div
      className={'cn-toast' + (it.leaving ? ' is-leaving' : it.className ? ' ' + it.className : '') + (x ? ' has-x' : '')}
      data-tone={tone}
      role={it.leaving ? undefined : tone === 'error' ? 'alert' : 'status'}
      aria-live={it.leaving ? undefined : tone === 'error' ? 'assertive' : 'polite'}
      data-testid={it.leaving ? undefined : it.testId}
      onMouseEnter={() => store.hover(it.id, true)}
      onMouseLeave={() => store.hover(it.id, false)}
    >
      {icon && <Codicon name={icon} size={14} className="cn-toast-ic" />}
      <div className="cn-toast-main">
        <div className="cn-toast-body">
          <div
            ref={text}
            className={'cn-toast-text' + (cut ? ' cut' : '') + (it.onTextClick ? ' click' : '')}
            data-testid={it.testId && !it.leaving ? `${it.testId}-text` : undefined}
            data-tip={cut ? full : undefined}
            data-side="right"
            onMouseEnter={measureCut}
            onClick={it.onTextClick ? (e) => it.onTextClick!(e.currentTarget, cut) : undefined}
          >
            {it.text}
          </div>
          {it.sub && <div className="cn-toast-sub">{it.sub}</div>}
        </div>
        {!!it.actions?.length && (
          <div className="cn-toast-acts">
            {it.actions.map((a, i) => (
              <button
                key={i}
                type="button"
                className={'cn-toast-btn' + (a.primary ? ' primary' : '') + (a.className ? ' ' + a.className : '')}
                data-testid={a.testId}
                disabled={a.disabled}
                {...a.attrs}
                onClick={() => {
                  a.run()
                  if (!a.stay) store.close(it.id, 'action')
                }}
              >
                {a.img ? <img className="cn-toast-img" src={a.img} width={14} height={14} alt="" draggable={false} /> : a.icon && <Codicon name={a.icon} size={14} />}
                <span>{a.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {x && (
        <button type="button" className="cn-toast-x" aria-label={closeLabel} onClick={() => store.close(it.id, 'close')}>
          <Codicon name="close" size={12} />
        </button>
      )}
    </div>
  )
}
