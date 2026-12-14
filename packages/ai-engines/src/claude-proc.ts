/**
 * 一个 claude -p 进程（task-wejy8）。两种用法，读它吐的每一行是同一套：
 * - 一问一答（once）：话从标准输入一次给完、关上，答完进程自己退出（只聊天、只读翻文件、不是全能模式的都这样）。
 * - 常驻（全能模式）：--input-format stream-json，标准输入一直开着，一条用户消息一行。一问答完（result）这一问就算完，
 *   进程不退：AI 派的后台子 Agent（Agent 工具 run_in_background）接着跑，跑的时候用户再问一句照样写进同一个进程；
 *   子 Agent 做完，命令行自己再起一轮（主 Agent 报结果），这一轮的字和步骤交给 EngineLater.reply。没有在跑的子 Agent 了才关标准输入，
 *   命令行把手上的做完自己退出。
 * 依据（2.1.340 真跑核过，编的内容，见 task-wejy8 交回）：code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode（标准输入开着能接着发；
 * 答的时候发的话等这几步做完再读）；code.claude.com/docs/en/sub-agents（-p 下派的子 Agent 默认放后台，做完以「完成通知」再起一轮）。
 * 后台子 Agent 的事件：system/task_started（task_id、tool_use_id、description、prompt）、子 Agent 自己的几步（parent_tool_use_id 是它的
 * tool_use_id）、system/task_notification（status completed / failed / stopped，summary）；停掉一个：control_request stop_task；
 * 停下这一问不停子 Agent：control_request interrupt；result 的 user_message_uuids 认出是哪一问的回答。
 *
 * 立即发送（task-irkps，调研 41mi 实测）：AI 答着时往标准输入再写一行 user 消息（不带 priority，默认 next），命令行在正在跑的工具做完、
 * 下一次问模型之前读到；--replay-user-messages 让它在读到那一刻把这一行原样回显（isReplay，带我们给的 uuid），界面据此写「第 N 步后」。
 * 这一轮先答完了（最后一步时插的），命令行自己拿这句另起一轮：result 的 user_message_uuids 没把插话都包进去时这一问先不收尾，
 * 下一轮的字和步骤接着记在这一问上，直到插话都答过（以前这种结果被当成子 Agent 报告，没有子 Agent 时字直接丢掉）。
 * 全能模式关着、给了收件箱时也用 stream-json 起（stream），只是这一问答完（插话都答过）就关标准输入，不常驻。
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { EngineAgent, EngineLater, EngineLaterReply, EngineOutcome, EngineRun, EngineStep } from './engines'
import { cliEnv } from './cli'
import { ClaudeText } from './claude-text'

/**
 * 起 Claude Code 时多给的环境变量（task-9pkxa 核过）：Claude Code 自己的「自动记忆」默认开着（code.claude.com/docs/en/memory：
 * 本机会话默认开，记在 ~/.claude/projects/<目录>/memory/，开工时读 MEMORY.md 进上下文），--setting-sources= 不读用户设置，
 * 用户在设置里关的 autoMemoryEnabled 也读不到。关掉它：记忆只走软件自己那一套（库里的 .canvas-notes/AI/记忆.md，设置 › 个性化能看能删）
 */
export const CLAUDE_ENV: Record<string, string> = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
import { t } from './shared/i18n'

/** 我们 MCP 服务在命令行里的名字（工具叫 mcp__canvas__…） */
export const MCP_NAME = 'canvas'

/** stream-json 里用得到的几样 */
interface ClaudeLine {
  type?: string
  subtype?: string
  session_id?: string
  is_error?: boolean
  result?: string
  user_message_uuids?: unknown
  /** --replay-user-messages 回显的那一行（我们写进去的 user 消息，读到了） */
  isReplay?: boolean
  /** Claude Code 自己补的用户消息（回答中途断了叫它接着写，claude-text.ts） */
  isSynthetic?: boolean
  uuid?: string
  event?: { type?: string; delta?: { type?: string; text?: string }; content_block?: { type?: string } }
  /** 子 Agent 里面的那几步带着它所在的 Agent 工具的 id（不报成步骤，只报给子 Agent 那一行） */
  parent_tool_use_id?: string | null
  message?: { content?: { type?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean; content?: unknown }[] }
  // system/task_*
  task_id?: string
  task_type?: string
  tool_use_id?: string
  parent_task_id?: string
  description?: string
  prompt?: string
  status?: string
  summary?: string
}

/** Claude Code 自己的、不是在动手的那几步（真跑见过 ToolSearch：用 MCP 工具前先把工具说明拿进来），不报成步骤行 */
const QUIET = new Set(['ToolSearch'])
/** 子 Agent 写了哪些文件：这几样工具的 file_path（做好的页面在结果里点得开） */
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

/** tool_result 的 content（字符串或 [{type:'text',text}]）的第一行，出错时当原因 */
export function firstLine(c: unknown): string {
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string' ? (x as { text: string }).text : '')).join('\n') : ''
  return (text.trim().split('\n')[0] ?? '').slice(0, 300)
}

const aborted = () => Object.assign(new Error(t('已停止')), { name: 'AbortError' })
const tagSession = <E extends Error>(e: E, session: string | undefined): E => (session ? Object.assign(e, { session }) : e)

/** 写在这一问上的：字、步骤往哪报（用户问的一问是 EngineRun，主 Agent 自己接着说的一轮是 EngineLaterReply） */
interface Sink {
  text: string
  streamed: boolean
  /** 正文怎么拼（漏出来的开头扔掉、中途断了接好，claude-text.ts）；text 是它给出去的字，答完用它的 final() */
  parse: ClaudeText
  steps: Map<string, { tool: string; input: Record<string, unknown> }>
  onText(d: string): void
  onStep?(s: EngineStep): void
  onTool?(name: string, input: Record<string, unknown>): void
}

interface Round extends Sink {
  r: EngineRun
  uuid: string
  result: string | null
  error: string | null
  resolve(o: EngineOutcome): void
  reject(e: Error): void
  done: boolean
  /** 写进去还没答过的插话：我们给的 uuid → 宿主的编号 */
  mids: Map<string, string>
  /** 已经报过「AI 读到了」的插话（uuid） */
  seen: Set<string>
  /** 最后一个结果已经收下（stream：标准输入关了、等进程退出）：不再收插话，来的留在收件箱里由宿主退回排队 */
  final: boolean
}

interface Auto extends Sink {
  reply: EngineLaterReply
}

/** 写文件、跑命令前要问的那两样（每一问换成这一问的；writeGate 的小服务问的时候才读） */
export interface GateHooks {
  write?: EngineRun['beforeWrite']
  tool?: EngineRun['beforeTool']
}

export interface ClaudeProcOpts {
  exe: string
  args: string[]
  cwd: string
  /** 常驻（全能模式）：stream-json 一条一条写；不给就是一问一答 */
  live: boolean
  /** 标准输入是 stream-json（常驻的一定是；全能模式关着、能立即发送时也是，这一问答完就关） */
  stream?: boolean
  /** 进程退出以后收拾（MCP 配置文件、写文件前问的小服务） */
  cleanup(): void
  hooks: GateHooks
  model?: string
  mcpToken?: string
  /** 起它时的权限和档（claudeSig）：下一问的不一样就不进这个进程 */
  sig: string
}

export class ClaudeProc {
  readonly child: ChildProcess
  readonly live: boolean
  readonly stream: boolean
  session?: string
  model?: string
  readonly mcpToken?: string
  readonly sig: string
  /** 不再接新的一问（全能模式、effort 换了）：只留给还在跑的子 Agent，做完就退 */
  retired = false
  readonly hooks: GateHooks
  /** 派出去的子 Agent（task_id →）；tool_use_id → task_id */
  private agents = new Map<string, EngineAgent>()
  private byTool = new Map<string, string>()
  private round: Round | null = null
  private auto: Auto | null = null
  private later?: EngineLater
  /** 标准输入关了：不再接新的一问，手上的做完就退 */
  closing = false
  closed = false
  readonly exited: Promise<void>
  private stderr = ''
  private buf = ''
  private safety: ReturnType<typeof setTimeout> | null = null
  /** 有会话号了（第一行 init）：常驻的登记在 registry 里，下一问找得到它 */
  onSession?: (id: string) => void

  constructor(private o: ClaudeProcOpts) {
    this.live = o.live
    this.stream = o.live || !!o.stream
    this.model = o.model
    this.hooks = o.hooks
    this.sig = o.sig
    if (o.mcpToken) this.mcpToken = o.mcpToken
    this.child = spawn(o.exe, o.args, { cwd: o.cwd, env: cliEnv(CLAUDE_ENV), stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stdout!.setEncoding('utf8')
    this.child.stdout!.on('data', (d: string) => {
      this.buf += d
      let nl: number
      while ((nl = this.buf.indexOf('\n')) !== -1) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        this.onLine(line)
      }
    })
    this.child.stderr!.setEncoding('utf8')
    this.child.stderr!.on('data', (d: string) => (this.stderr = (this.stderr + d).slice(-4000)))
    // 进程一启动就退出时写不进去（EPIPE）；为什么退出由 close 报
    this.child.stdin!.on('error', () => undefined)
    this.exited = new Promise((ok) => {
      this.child.on('error', (e) => {
        this.fail(new Error(t('无法启动 {name}：{error}', { name: o.exe, error: e.message })))
        ok()
      })
      this.child.on('close', (code) => {
        this.onClose(code)
        ok()
      })
    })
  }

  /** 还能接新的一问（常驻、标准输入没关、进程还在） */
  get open() {
    return this.live && !this.closing && !this.closed && !this.retired
  }

  /** 这个子 Agent 是不是这个进程派的 */
  has(id: string) {
    return this.agents.has(id)
  }

  /** 不接新的一问了；没有在跑的、没在答的就马上收尾 */
  retire() {
    this.retired = true
    this.maybeClose()
  }

  /** 正在答的（用户问的一问，或主 Agent 自己接着说的一轮） */
  get busy() {
    return !!this.round || !!this.auto
  }

  get running() {
    return [...this.agents.values()].some((a) => a.status === 'run')
  }

  list(): EngineAgent[] {
    return [...this.agents.values()].map((a) => ({ ...a, ...(a.paths ? { paths: [...a.paths] } : {}) }))
  }

  /** 问一句。prompt：一问一答时是整段话；常驻时是 stream-json 的 message.content（字，或字和图的块） */
  send(r: EngineRun, content: string | unknown[]): Promise<EngineOutcome> {
    if (r.signal.aborted) return Promise.reject(aborted())
    // 一问一答的进程派不了后台子 Agent（全能模式关着），不接后台事
    if (r.later && this.live) this.later = r.later
    // 这一问的「写之前问一声」（常驻进程的小服务是第一问开的，换成这一问的；手机全能模式的 tool 一直留着，见 endRound）
    this.hooks.write = r.beforeWrite
    if (r.beforeTool) this.hooks.tool = r.beforeTool
    if (r.model && this.live && this.model && r.model !== this.model) {
      // 换了模型：常驻进程里换（control_request set_model，2.1.340 核过）
      this.control({ subtype: 'set_model', model: r.model })
      this.model = r.model
    }
    return new Promise<EngineOutcome>((resolve, reject) => {
      const uuid = randomUUID()
      const round: Round = {
        r,
        uuid,
        text: '',
        streamed: false,
        parse: new ClaudeText((d) => {
          round.streamed = true
          round.text += d
          round.onText(d)
        }),
        steps: new Map(),
        result: null,
        error: null,
        done: false,
        mids: new Map(),
        seen: new Set(),
        final: false,
        onText: (d) => r.onText(d),
        ...(r.onStep ? { onStep: (s: EngineStep) => r.onStep!(s) } : {}),
        ...(r.onTool ? { onTool: (n: string, i: Record<string, unknown>) => r.onTool!(n, i) } : {}),
        resolve,
        reject,
      }
      this.round = round
      const stop = () => {
        if (round.done) return
        if (!this.live) return void this.child.kill('SIGTERM')
        // 还有没读到的插话：interrupt 以后命令行会拿它另起一轮（界面上它已经退回问框了），没有子 Agent 在跑就整个结束（会话在盘上，下一问 --resume）
        if ([...round.mids.keys()].some((u) => !round.seen.has(u)) && !this.running) return void this.child.kill('SIGTERM')
        // 常驻：只停这一问，后台的子 Agent 照跑（和终端里按 esc 一样）；它报回 error_during_execution 时这一问算停下了。
        // 几秒还没回：没有子 Agent 在跑就整个进程结束，有就先把这一问算停下
        this.control({ subtype: 'interrupt' })
        setTimeout(() => {
          if (round.done) return
          if (!this.running) this.child.kill('SIGTERM')
          else this.endRound(round, () => round.reject(tagSession(aborted(), this.session)))
        }, 4000).unref?.()
      }
      r.signal.addEventListener('abort', stop, { once: true })
      // 立即发送：收件箱来一句写一句（只在 stream-json 起的进程里能写）
      const offInbox = this.stream && r.inbox ? r.inbox.on(() => this.pump(round)) : null
      const off = () => {
        r.signal.removeEventListener('abort', stop)
        offInbox?.()
      }
      round.resolve = (o) => (off(), resolve(o))
      round.reject = (e) => (off(), reject(e))
      if (!this.stream) return void this.child.stdin!.end(typeof content === 'string' ? content : '')
      this.write({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null })
      this.pump(round)
    })
  }

  /** 收件箱里的插话写进去（这一问还在答、最后一个结果还没收下时）；写进去就算收下了，答完它这一问才收尾 */
  private pump(round: Round) {
    const inbox = round.r.inbox
    if (!inbox || round.done || round.final || this.closing || this.closed || round.r.signal.aborted) return
    for (const it of inbox.take()) {
      const uuid = randomUUID()
      round.mids.set(uuid, it.id)
      const content = it.images?.length ? [{ type: 'text', text: it.text }, ...it.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }))] : it.text
      this.write({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null })
    }
  }

  /** 这几句插话 AI 读到了（回显那一刻；没有回显的老版本在答过它的结果里补报） */
  private markSeen(round: Round, uuids: Iterable<string>) {
    for (const u of uuids) {
      const id = round.mids.get(u)
      if (id === undefined || round.seen.has(u)) continue
      round.seen.add(u)
      round.r.inbox?.seen(id)
    }
  }

  /** 停掉一个子 Agent（control_request stop_task）：命令行报 task_notification stopped，这一个记成中断了 */
  stopAgent(id: string): boolean {
    const a = this.agents.get(id)
    if (!a || a.status !== 'run' || this.closed) return false
    this.control({ subtype: 'stop_task', task_id: id })
    return true
  }

  /** 停下主 Agent 自己接着说的那一轮（子 Agent 不停） */
  stopReply(): boolean {
    if (!this.auto || this.closed) return false
    this.control({ subtype: 'interrupt' })
    return true
  }

  /** 软件退出：整个进程结束，还在跑的子 Agent 记成中断了 */
  kill() {
    if (!this.closed) this.child.kill('SIGTERM')
  }

  private write(m: unknown) {
    if (this.closed || this.child.stdin!.destroyed) return
    this.child.stdin!.write(JSON.stringify(m) + '\n')
  }

  private control(request: Record<string, unknown>) {
    this.write({ type: 'control_request', request_id: randomUUID(), request })
  }

  private emitAgents() {
    this.later?.agents(this.list(), this.session)
  }

  /** 字、步骤报到哪：用户问的那一问；没有就是主 Agent 自己接着说的一轮（子 Agent 做完、停下以后） */
  private sink(): Sink | null {
    if (this.round) return this.round
    if (this.auto) return this.auto
    if (!this.later) return null
    const reply = this.later.reply()
    const a: Auto = {
      reply,
      text: '',
      streamed: false,
      parse: new ClaudeText((d) => {
        a.streamed = true
        a.text += d
        reply.onText(d)
      }),
      steps: new Map(),
      onText: (d) => reply.onText(d),
      onStep: (s) => reply.onStep(s),
    }
    this.auto = a
    return a
  }

  private onLine(line: string) {
    if (!line.trim()) return
    let m: ClaudeLine
    try {
      m = JSON.parse(line) as ClaudeLine
    } catch {
      return // 不是事件的行（比如升级提示）不管
    }
    if (typeof m.session_id === 'string' && m.session_id !== this.session) {
      this.session = m.session_id
      this.onSession?.(m.session_id)
    }
    if (m.type === 'system') return this.onSystem(m)
    // 子 Agent 自己的几步：只记成它那一行「在做哪一步」、写了哪些文件，不进对话
    if (m.parent_tool_use_id) {
      const a = this.agents.get(this.byTool.get(m.parent_tool_use_id) ?? '')
      if (!a || m.type !== 'assistant') return
      for (const c of m.message?.content ?? []) {
        if (c.type !== 'tool_use' || !c.name || QUIET.has(c.name)) continue
        a.step = { tool: c.name, input: c.input ?? {} }
        const p = c.input?.file_path ?? c.input?.notebook_path
        if (WRITES.has(c.name) && typeof p === 'string' && p && !(a.paths ?? []).includes(p)) a.paths = [...(a.paths ?? []), p]
      }
      return this.emitAgents()
    }
    if (m.type === 'result') return this.onResult(m)
    // 立即发送的那句回显了：AI 读到了（第一问自己的回显、子 Agent 那几轮的不管）
    if (m.type === 'user' && m.isReplay) {
      if (this.round && m.uuid) this.markSeen(this.round, [m.uuid])
      return
    }
    // 正文：调完工具接着说的另起一段、漏出来的开头扔掉、中途断了 Claude Code 补的那句不给（claude-text.ts）
    if ((m.type === 'stream_event' && m.event) || (m.type === 'user' && m.isSynthetic)) {
      this.sink()?.parse.line(m)
    } else if (m.type === 'assistant') {
      const uses = (m.message?.content ?? []).filter((c) => c.type === 'tool_use' && c.name)
      if (!uses.length) return
      const s = this.sink()
      if (!s) return
      for (const c of uses) {
        s.onTool?.(c.name!, c.input ?? {})
        // 我们 MCP 的由 MCP 服务自己报；它自己找工具的那一步不是在动手，不报
        if (!s.onStep || !c.id || c.name!.startsWith(`mcp__${MCP_NAME}__`) || QUIET.has(c.name!)) continue
        s.steps.set(c.id, { tool: c.name!, input: c.input ?? {} })
        s.onStep({ id: c.id, tool: c.name!, input: c.input ?? {}, status: 'run' })
      }
    } else if (m.type === 'user') {
      const s = this.round ?? this.auto
      if (!s?.onStep) return
      for (const c of m.message?.content ?? []) {
        const step = c.type === 'tool_result' && c.tool_use_id ? s.steps.get(c.tool_use_id) : undefined
        if (!step) continue
        s.steps.delete(c.tool_use_id!)
        // 跑命令出错的原话「Exit code 1」写成中文，和 Codex 那边一样
        s.onStep({ id: c.tool_use_id!, ...step, status: c.is_error ? 'err' : 'ok', ...(c.is_error ? { detail: firstLine(c.content).replace(/^Exit code (\d+)$/, (_m, n: string) => t('退出码 {n}', { n })) } : {}) })
      }
    }
  }

  private onSystem(m: ClaudeLine) {
    if (m.subtype === 'task_started') {
      // 只记主 Agent 派的子 Agent（不记后台命令、子 Agent 再派的）
      if (m.task_type !== 'local_agent' || m.parent_task_id || !m.task_id) return
      const a: EngineAgent = { id: m.task_id, name: (m.description ?? '').trim() || t('子 Agent'), startedAt: Date.now(), status: 'run', ...(m.prompt ? { prompt: m.prompt } : {}) }
      this.agents.set(a.id, a)
      if (m.tool_use_id) this.byTool.set(m.tool_use_id, a.id)
      return this.emitAgents()
    }
    if (m.subtype === 'task_notification') {
      const a = m.task_id ? this.agents.get(m.task_id) : undefined
      if (!a || a.status !== 'run') return
      a.status = m.status === 'completed' ? 'ok' : m.status === 'failed' ? 'err' : 'cut'
      a.endedAt = Date.now()
      if (m.summary) a.summary = m.summary
      this.emitAgents()
      // 做完以后命令行自己再起一轮报结果；万一没起，过一会儿没事可做时照样关
      if (this.safety) clearTimeout(this.safety)
      this.safety = setTimeout(() => this.maybeClose(), 30_000)
      this.safety.unref?.()
    }
  }

  private onResult(m: ClaudeLine) {
    const ok = m.subtype === 'success' && !m.is_error
    const uuids = Array.isArray(m.user_message_uuids) ? (m.user_message_uuids as unknown[]) : null
    const round = this.round
    // 这一问的回答：result 里写着这一问或它的插话的 uuid（没写的老版本：有问着的就是它）
    if (round && (!this.live || !uuids || uuids.includes(round.uuid) || uuids.some((u) => round.mids.has(u as string)) || !this.auto)) {
      // 答过的插话：没回显过的这时补报读到了，然后不再等它（没写 uuid 的老版本：当全答过了）
      const covered = uuids ? [...round.mids.keys()].filter((u) => uuids.includes(u)) : [...round.mids.keys()]
      this.markSeen(round, covered)
      for (const u of covered) round.mids.delete(u)
      if (ok) round.result = m.result ?? ''
      else round.error = (m.subtype === 'success' ? m.result : m.subtype) || t('未知原因')
      // 最后一步时插的话还没答：命令行自己另起一轮答它，这一问先不收尾（停下、出错照常收尾）
      if (ok && round.mids.size && !round.r.signal.aborted) return
      round.final = true
      // 一问一答：等进程退出再算完（stderr 收全、临时文件删掉）；stream 的先关标准输入，命令行答完自己退出；常驻的这就算完
      if (this.live) this.finishRound(round)
      else if (this.stream) this.child.stdin!.end()
    } else if (this.auto) {
      const a = this.auto
      this.auto = null
      const text = a.streamed ? a.parse.final().trim() : (m.result ?? '')
      if (!a.streamed && m.result) a.reply.onText(m.result)
      a.reply.done({ text, ...(this.session ? { session: this.session } : {}), ...(ok ? {} : { error: (m.subtype === 'success' ? m.result : m.subtype) || t('未知原因') }) })
    }
    this.maybeClose()
  }

  private endRound(round: Round, f: () => void) {
    if (round.done) return
    round.done = true
    if (this.round === round) this.round = null
    // 这一问做完：写文件前不再等这一问的点头（手机全能模式的 tool 留着：后台子 Agent 删东西照样先问手机，问不成就不做）
    this.hooks.write = undefined
    f()
  }

  private finishRound(round: Round) {
    this.endRound(round, () => {
      if (round.r.signal.aborted) return round.reject(tagSession(aborted(), this.session))
      if (round.error) {
        const reason = round.error === 'error_max_turns' ? t('已达步数上限') : round.error
        const why = this.stderr.trim().split('\n').slice(-3).join(' ')
        return round.reject(tagSession(new Error(why ? t('Claude Code 未完成回答：{reason}（{why}）', { reason, why }) : t('Claude Code 未完成回答：{reason}', { reason })), this.session))
      }
      if (!round.streamed && round.result) round.r.onText(round.result)
      round.resolve({ text: round.streamed ? round.parse.final().trim() : (round.result ?? ''), ...(this.session ? { session: this.session } : {}) })
    })
  }

  /** 没有在答的、没有在跑的子 Agent 了：关标准输入，命令行把手上的做完自己退出 */
  maybeClose() {
    if (!this.live || this.closing || this.closed || this.busy || this.running) return
    this.closing = true
    this.child.stdin!.end()
  }

  private fail(e: Error) {
    const round = this.round
    if (round) this.endRound(round, () => round.reject(e))
  }

  private onClose(code: number | null) {
    if (this.closed) return
    this.onLine(this.buf)
    this.buf = ''
    this.closed = true
    this.closing = true
    if (this.safety) clearTimeout(this.safety)
    // 还在跑的子 Agent 跟着进程没了：记成中断了（界面上给「重新运行」）
    let cut = false
    for (const a of this.agents.values()) {
      if (a.status !== 'run') continue
      a.status = 'cut'
      a.endedAt = Date.now()
      cut = true
    }
    if (cut) this.emitAgents()
    const why = this.stderr.trim().split('\n').slice(-3).join(' ')
    const round = this.round
    if (round) {
      this.endRound(round, () => {
        if (round.r.signal.aborted) return round.reject(tagSession(aborted(), this.session))
        const reason = round.error === 'error_max_turns' ? t('已达步数上限') : round.error
        if (round.error) return round.reject(tagSession(new Error(why ? t('Claude Code 未完成回答：{reason}（{why}）', { reason, why }) : t('Claude Code 未完成回答：{reason}', { reason })), this.session))
        if (round.result === null && !round.text) {
          return round.reject(tagSession(new Error(code ? (why ? t('Claude Code 已退出（{code}）：{why}', { code, why }) : t('Claude Code 已退出（{code}）', { code })) : t('Claude Code 没有返回回答。请确认本机 Claude Code 已登录（在终端运行 claude）。')), this.session))
        }
        if (!round.streamed && round.result) round.r.onText(round.result)
        round.resolve({ text: round.streamed ? round.parse.final().trim() : (round.result ?? ''), ...(this.session ? { session: this.session } : {}) })
      })
    }
    const a = this.auto
    if (a) {
      this.auto = null
      const text = a.parse.final().trim()
      a.reply.done({ text, ...(this.session ? { session: this.session } : {}), ...(text ? {} : { error: code ? t('Claude Code 已退出（{code}）', { code }) : t('未知原因') }) })
    }
    this.later?.closed?.()
    this.o.cleanup()
  }
}
