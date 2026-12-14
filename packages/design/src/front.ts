/**
 * 窗口在不在前面、看不看得见（task-3pz4m 从 wall.ts 抽出来）：主题渐变的色块、AI 动手的流光都只在窗口在前面、看得见时动，
 * 别的软件在前面（窗口失焦）、收进程序坞、被盖住、切走的桌面时停在原处，回来接着动。一个软件只一份监听。
 * e2e：测试窗口从不激活（不抢用户的焦点），当它一直在前面；测试自己发 blur / focus 看停不停（markFront）。
 */
let front = typeof document !== 'undefined' && document.hasFocus()
let watching = false
const subs = new Set<() => void>()

function watch() {
  if (watching) return
  watching = true
  const tell = () => {
    for (const f of subs) f()
  }
  window.addEventListener('focus', () => {
    front = true
    tell()
  })
  window.addEventListener('blur', () => {
    front = false
    tell()
  })
  document.addEventListener('visibilitychange', tell)
}

/** 测试模式：窗口从不激活，当它在前面（之后的 blur / focus 照常算） */
export function markFront(): void {
  front = true
  for (const f of subs) f()
}

/** 窗口在前面、看得见 */
export function isFront(): boolean {
  watch()
  return front && document.visibilityState === 'visible'
}

/** 在前面 / 不在前面变了时调；返回退订 */
export function onFront(f: () => void): () => void {
  watch()
  subs.add(f)
  return () => subs.delete(f)
}
