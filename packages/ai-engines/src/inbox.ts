/**
 * 宿主那一半的收件箱（task-irkps 立即发送）：一问一个，画布笔记的 runAgentTurn、ParaRead 的对话都用这一份。
 * 界面发来一句就 push（这一问已经结束、关了就回 false，界面退回排队）；引擎 take 走就算收下；这一问结束时 close，
 * 还没被取走的那几句交回去（最后一步时的空当），宿主把它们退回排队、当下一问的第一句，不会丢。
 */
import type { EngineInbox, EngineInterject } from './engines'

export interface HostInbox extends EngineInbox {
  /** 放一句；这一问已经结束（关了）返回 false */
  push(it: EngineInterject): boolean
  /** 这一问结束：关上，返回还没被引擎取走的几句 */
  close(): EngineInterject[]
}

export function createInbox(onSeen: (id: string) => void): HostInbox {
  let items: EngineInterject[] = []
  const subs = new Set<() => void>()
  let closed = false
  return {
    push(it) {
      if (closed) return false
      items.push(it)
      for (const cb of [...subs]) cb()
      return true
    },
    take() {
      const got = items
      items = []
      return got
    },
    on(cb) {
      subs.add(cb)
      return () => void subs.delete(cb)
    },
    seen(id) {
      if (!closed) onSeen(id)
    },
    close() {
      closed = true
      subs.clear()
      const left = items
      items = []
      return left
    },
  }
}
