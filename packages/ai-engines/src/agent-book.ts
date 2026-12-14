/**
 * 每段对话派过的子 Agent（task-wejy8），主进程那一层：画布笔记右栏 AI、读 PDF、手机全能模式、ParaRead 共用这一本。
 * 引擎报来的（EngineAgent）换成共通的 SubAgent（步骤行的说法、库里的路径），按对话的 key 记着、存进一个 json，
 * 软件重开时上次还在跑的记成中断了。停掉一个、重新运行一个也在这里（找到那段对话的引擎和会话号）。
 * 只用 Node 的 fs；不引 Electron。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Engine, EngineAgent, EngineLater, EngineLaterReply } from './engines'
import { cutRunning, publicAgent, rerunPrompt, type SubAgent, type SubAgentRecord } from './shared/subagents'

export interface AgentBookHost {
  /** 存在哪（userData 下的一个 json） */
  file: string
  /** 子 Agent 正在做的那一步换成步骤行的说法（「运行命令 ls -la」）；key 是哪段对话（宿主记它写了哪些文件） */
  step(tool: string, input: Record<string, unknown>, key: string): string
  /** 它写的文件：库里的换成相对库根，别的照绝对路径 */
  path(abs: string): string
  /** 这段对话的清单变了（发给界面、发给 iPad） */
  changed(key: string, list: SubAgent[]): void
}

/** 一段对话最多留几个（新的在后） */
const KEEP = 20

export interface AgentBook {
  list(key: string): SubAgent[]
  /**
   * 这一问交给引擎的 later：子 Agent 的变化记进 key 这段对话；主 Agent 自己接着说的一轮交给 reply（宿主写进对话）。
   * engine：这一问用的引擎（停掉一个时找它）；session 在有了以后才知道，答完由宿主 bind
   */
  later(key: string, engine: Engine, reply: () => EngineLaterReply, closed?: () => void): EngineLater
  /** 这段对话现在的会话号（停掉、接着问都认它） */
  bind(key: string, session: string | undefined): void
  stop(key: string, id: string): boolean
  /** 停下主 Agent 自己接着说的那一轮 */
  stopReply(key: string): boolean
  /** 重新运行：交给主 Agent 的那段话（照原来的描述和原话），这一行从清单拿掉；找不到、还在跑是 null */
  rerun(key: string, id: string): string | null
  /** 收起清单：做完、中断、失败的都拿掉（在跑的留着） */
  clear(key: string): void
  /** 马上写盘（软件退出时）；cut：还在跑的一起记成中断了 */
  flush(cut?: boolean): void
}

export function agentBook(h: AgentBookHost): AgentBook {
  const book = new Map<string, SubAgentRecord[]>()
  /** 每段对话最近一问的引擎和会话号；每个子 Agent 是哪个进程派的（手机一问一个进程，停掉时找对那个） */
  type Owner = { engine: Engine; session?: string }
  const owners = new Map<string, Owner>()
  const ownerOf = new Map<string, Owner>()
  try {
    const raw = JSON.parse(readFileSync(h.file, 'utf8')) as Record<string, SubAgentRecord[]>
    const now = Date.now()
    for (const [k, v] of Object.entries(raw)) if (Array.isArray(v) && v.length) book.set(k, cutRunning(v.filter((a) => a && typeof a.id === 'string' && typeof a.name === 'string'), now))
  } catch (e) {
    // 第一次用、还没有这个文件
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error('子 Agent 清单读不出来，重新记', e)
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const write = () => {
    if (timer) clearTimeout(timer)
    timer = null
    mkdirSync(dirname(h.file), { recursive: true })
    writeFileSync(h.file, JSON.stringify(Object.fromEntries(book)))
  }
  const save = () => {
    if (timer) return
    timer = setTimeout(write, 200)
    timer.unref?.()
  }
  const show = (key: string) => (book.get(key) ?? []).map(publicAgent)
  const put = (key: string, list: SubAgentRecord[]) => {
    if (list.length) book.set(key, list.slice(-KEEP))
    else book.delete(key)
    save()
    h.changed(key, show(key))
  }
  const record = (key: string, a: EngineAgent, old: SubAgentRecord | undefined): SubAgentRecord => {
    const done = a.status !== 'run'
    const paths = (a.paths ?? []).map(h.path)
    const label = (a.summary ?? '').trim().split('\n').find((l) => l.trim())?.trim().slice(0, 160) ?? ''
    return {
      id: a.id,
      name: a.name,
      startedAt: old?.startedAt ?? a.startedAt,
      ...(a.endedAt !== undefined ? { endedAt: a.endedAt } : {}),
      ...(a.step && !done ? { step: h.step(a.step.tool, a.step.input, key) } : {}),
      status: a.status,
      ...(done && (label || paths.length) ? { result: { label, ...(paths.length ? { paths } : {}) } } : {}),
      ...(a.prompt ? { prompt: a.prompt } : old?.prompt ? { prompt: old.prompt } : {}),
    }
  }
  return {
    list: show,
    later(key, engine, reply, closed) {
      const own = owners.get(key)
      const owner: Owner = { engine, ...(own?.engine === engine && own.session ? { session: own.session } : {}) }
      owners.set(key, owner)
      return {
        agents(list, session) {
          if (session) owner.session = session
          const cur = book.get(key) ?? []
          const next = [...cur]
          for (const a of list) {
            if (!ownerOf.has(a.id)) ownerOf.set(a.id, owner)
            const i = next.findIndex((x) => x.id === a.id)
            if (i === -1) next.push(record(key, a, undefined))
            else next[i] = record(key, a, next[i])
          }
          put(key, next)
        },
        reply,
        closed() {
          // 进程没了：它派的、还记着在跑的（引擎报过 cut 的已经改了）一律中断了；别的进程派的（换了参数另起的那个还在跑）不动
          const cur = book.get(key) ?? []
          if (cur.some((a) => a.status === 'run' && ownerOf.get(a.id) === owner)) put(key, cur.map((a) => (a.status === 'run' && ownerOf.get(a.id) === owner ? { ...a, status: 'cut' as const, endedAt: Date.now() } : a)))
          closed?.()
        },
      }
    },
    bind(key, session) {
      const own = owners.get(key)
      if (own && session) own.session = session
    },
    stop(key, id) {
      const own = book.get(key)?.some((a) => a.id === id) ? ownerOf.get(id) : undefined
      return !!own?.session && !!own.engine.stopAgent?.(own.session, id)
    },
    stopReply(key) {
      const own = owners.get(key)
      return !!own?.session && !!own.engine.stopReply?.(own.session)
    },
    rerun(key, id) {
      const a = book.get(key)?.find((x) => x.id === id)
      if (!a || a.status === 'run') return null
      // 换成新派的那一个（新的进清单时另有 id），中断的这一行拿掉
      put(key, (book.get(key) ?? []).filter((x) => x.id !== id))
      return rerunPrompt(a)
    },
    clear(key) {
      put(key, (book.get(key) ?? []).filter((a) => a.status === 'run'))
    },
    flush(cut) {
      if (cut) for (const [k, v] of book) if (v.some((a) => a.status === 'run')) book.set(k, cutRunning(v, Date.now()))
      write()
    },
  }
}
