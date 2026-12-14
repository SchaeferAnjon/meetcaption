/**
 * 四家本机 AI 命令行，统一成一个样子：给一段话，边生成边吐字，能用我们的 MCP 工具，能接着上一轮聊。
 * - Claude Code：claude -p --output-format stream-json（只聊天一轮一个进程，--resume 接着聊；全能模式一段对话一个常驻进程，
 *   后台子 Agent 跑完为止，见 claude-proc.ts）
 * - Codex：codex app-server（JSON-RPC，一行一条）
 * - Gemini CLI：gemini --acp；OpenCode：opencode acp（都是 ACP）
 * 两种模式（2026-11-19 用户要的，默认全能）：
 * - 全能模式开着（EngineRun.omni）：和用户在终端里用这家命令行一样能干：读写这台 Mac 上的文件、跑命令、上网、开子 Agent，不停下来问
 *   （软件里没法弹命令行自己的权限确认）。我们的 MCP 工具照样给；AI 自己改了库里的文件，这一轮结束由 agent/index.ts 一起提交。
 *   给了 beforeTool（手机全能模式、画布今日）时四家的每一步先过它（删、推送、改库外东西的先问用户），见 EngineRun.beforeTool、gate-map.ts。
 * - 关着：AI 自己不能写文件、跑命令、上网，改笔记只能走我们的工具（新建、改写、改名、挪、删都有），库里的文件能只读翻。
 *
 * 各家怎么接参照了 Claudian（github.com/yishentu/claudian，MIT，版权 (c) 2025 Yishen Tu）的
 * src/providers/claude、src/providers/codex、src/providers/acp，许可声明见仓库根目录 THIRD_PARTY_NOTICES.md。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { EngineId } from './shared'
import { effortOption, ENGINE_LABEL, type ModelOption } from './shared'
import type { CliId } from './shared'
import { cliEnv, findCli, INSTALL_HINT } from './cli'
import { t } from './shared/i18n'
import { RpcProcess } from './jsonrpc'
import { type AcpCall, codexGate, geminiGate, type GateStep, opencodeGate, passGate } from './gate-map'
import { ClaudeProc, firstLine, type GateHooks, MCP_NAME } from './claude-proc'

export { MCP_NAME }

export interface EngineRun {
  prompt: string
  system: string
  /**
   * system 附在命令行自己的系统提示后面，不整个换掉（CN-89，读 PDF 讲解）：Claude Code 用 --append-system-prompt，
   * 读用户自己的设置（~/.claude 里的 CLAUDE.md、讲解偏好）但关掉 hooks（不让每问一次都跑用户的开场钩子），MCP 仍只接我们给的。
   * 不给（AI 浮窗动手、/ 命令、梦游）：--system-prompt 整个换掉、一个设置都不读。Codex、ACP 本来就是附在后面
   */
  appendSystem?: boolean
  cwd: string
  /** 不给就是只聊天、不用工具（/总结、/翻译 这类命令） */
  mcp?: { url: string; token: string; tools: string[] }
  /** 上一轮的会话号，接着聊 */
  session?: string
  /**
   * 旁支（CN-90）：不接着 session 聊，从它整段分叉出一个新会话再问（返回的 session 是新的）。
   * Claude Code：--resume <session> --fork-session（命令行只能整段分叉，和 Dispatch 一样从最后一个回答分）；Codex：thread/fork；
   * Gemini、OpenCode 没有分叉：开新会话、history（调用方给的那一轮问答原文）放在第一问前面。分叉不了（会话没了）也是这样
   */
  fork?: boolean
  /**
   * 换模型：Claude Code 的 --model（翻译这类要快的活用便宜的）、Codex 的 turn/start model（CN-91）；
   * OpenCode 的 session/set_config_option、Gemini 的 session/set_model（task-m55m7，开会话以后、问之前换）
   */
  model?: string
  /** 想多久（CN-91）：Claude Code 的 --effort、Codex 的 turn/start effort、OpenCode 的 thought_level 那一项；不给用命令行自己的默认档；Gemini 没有 */
  effort?: string
  /** 会话接不上（软件重开过）时补在前面的最近几轮对话 */
  history?: string
  /** 跟着这段话一起给的图（读 PDF 时框的那块）：data 是 base64，path 是本机的绝对路径（Codex 只认文件） */
  images?: EngineImage[]
  /** 不给工具时也留着会话、能接着聊（读 PDF 的问答要追问；/ 命令那种问一次就完的不留） */
  keepSession?: boolean
  /** 只给只读的 Read、Glob、Grep 自己翻库里的文件（「让 Claude 帮我找」），不接我们的 MCP；只有 Claude Code 认 */
  readOnly?: boolean
  /** AI 每调一次工具报一声（「让 Claude 帮我找」把过程显示出来） */
  onTool?(name: string, input: Record<string, unknown>): void
  /**
   * 全能模式（2026-11-19，默认开）：开着：这家命令行自带的工具全给、不停下来问（bypassPermissions、danger-full-access、yolo）；
   * 关着：只给我们的工具和库里只读翻文件。不给 mcp 也照全能模式跑，只是不接 MCP（ParaRead 没有我们的工具，也要全能模式）；
   * 画布笔记开着全能模式时总给 mcp
   */
  omni?: boolean
  /** 这家命令行自己的工具（不是我们 MCP 的）开始、做完：对话里的步骤行（全能模式下跑命令、写文件、上网搜这些） */
  onStep?(s: EngineStep): void
  /**
   * 全能模式下命令行自己写文件（Write、Edit、MultiEdit、NotebookEdit）之前问一声，返回了才写（AI 对话同时跑：另一段对话在写同一个文件时等着）。
   * path 是它给的路径（绝对的）。只有 Claude Code 认（PreToolUse 钩子），别家照常直接写
   */
  beforeWrite?(path: string): Promise<void>
  /**
   * 全能模式下命令行自己的一步（跑命令、写文件……）做之前问一声（手机全能模式：删文件、推送、跑改库外东西的命令先在手机上点头）：
   * 返回 null 照做，返回一句话就不做、把这句话交给 AI 当原因。id 是这一步的编号（和 onStep 的 id 一样，命令行给了才有）。
   * 四家都认（2026-11-25）：Claude Code 走 PreToolUse 钩子；Codex、Gemini、OpenCode 给了它就让命令行每一步先来要批准
   * （Codex approvalPolicy untrusted、Gemini --approval-mode default、OpenCode bash / edit / webfetch / external_directory 设 ask），
   * 要批准的那一步换成 Claude Code 的叫法（gate-map.ts）交给它。别家不能把原因交给 AI，只能说没批准。不给照旧不问
   */
  beforeTool?(tool: string, input: Record<string, unknown>, id?: string): Promise<string | null>
  /**
   * 这一问答完以后还会来的（task-wejy8）：AI 派的后台子 Agent 的变化，子 Agent 做完以后主 Agent 自己接着说的一轮。
   * 只有 Claude Code 全能模式有（常驻进程，claude-proc.ts）；同一段对话后面的一问给了新的就换成新的
   */
  later?: EngineLater
  /**
   * AI 干活时用户立即发送的话（task-irkps）：引擎在这一步做完、下一次问模型之前把它交给 AI，已经做的步骤不丢、不打断。
   * 宿主给（能不能给看 canInterject）；不给就只能排队。run() 要等收下的都答完再 resolve（一个回答里装着原问题和插话的全部步骤）
   */
  inbox?: EngineInbox
  signal: AbortSignal
  onText(delta: string): void
}

/** 立即发送的一句（task-irkps） */
export interface EngineInterject {
  /** 宿主给的编号：AI 读到时 seen 报回它 */
  id: string
  text: string
  /** 跟着这句一起给的图（只给能收的那几家，canInterjectImages） */
  images?: EngineImage[]
}

/**
 * 这一问的收件箱（task-irkps）：宿主往里放用户立即发送的话，引擎取走交给 AI。
 * 取走了就算引擎收下了，引擎负责交给 AI 并答完；没取走的，这一轮结束时宿主自己退回排队（最后一步那种空当，不会丢）
 */
export interface EngineInbox {
  /** 拿走还没交给 AI 的几句（先发的在前） */
  take(): EngineInterject[]
  /** 来了新的一句时叫 cb；返回取消 */
  on(cb: () => void): () => void
  /** AI 读到了这一句（Claude Code 回显那一刻、Codex 报 userMessage 那一刻、自带循环交给模型那一刻、OpenCode 下一步开始时） */
  seen(id: string): void
}

/** 派出去的一个子 Agent（引擎这一层的；宿主把 step 换成步骤行的说法、paths 换成库里的路径，成了 @cn/ai-engines/shared 的 SubAgent） */
export interface EngineAgent {
  /** 命令行给的 task_id（停掉它用这个） */
  id: string
  name: string
  /** 派它时交给它的原话（重新运行照这个） */
  prompt?: string
  startedAt: number
  endedAt?: number
  status: 'run' | 'ok' | 'err' | 'cut'
  /** 它正在做的那一步（工具名和参数，和 EngineStep 一样的叫法） */
  step?: { tool: string; input: Record<string, unknown> }
  /** 做完报回来的话 */
  summary?: string
  /** 它写过的文件（绝对路径） */
  paths?: string[]
}

/** 主 Agent 自己接着说的一轮（子 Agent 做完、停下以后命令行自己起的） */
export interface EngineLaterReply {
  onText(delta: string): void
  onStep(s: EngineStep): void
  done(o: { text: string; session?: string; error?: string }): void
}

export interface EngineLater {
  /** 子 Agent 有变化：这一段对话里全部的（这个进程派过的）；session 是派它们的那个会话（停掉时找它） */
  agents(list: EngineAgent[], session?: string): void
  /** 主 Agent 自己开始说了：返回这一轮往哪报 */
  reply(): EngineLaterReply
  /** 常驻进程退出了（还在跑的已经记成中断了，agents 报过） */
  closed?(): void
}

/**
 * 命令行自己的一步。各家的叫法统一成 Claude Code 的：Bash（跑命令）、Read、Write、Edit、Glob、Grep、WebSearch、WebFetch、Task（子 Agent）……
 * input 也照 Claude Code 的字段（command、file_path、pattern、query、url、description）；id 是这家给的，开始和做完对得上
 */
export interface EngineStep {
  id: string
  tool: string
  input: Record<string, unknown>
  status: 'run' | 'ok' | 'err'
  /** 出错时的原因（第一行） */
  detail?: string
}

export interface EngineImage {
  mime: 'image/png' | 'image/jpeg'
  data: string
  path: string
}

export interface EngineOutcome {
  text: string
  session?: string
}

export interface Engine {
  id: EngineId
  label: string
  run(r: EngineRun): Promise<EngineOutcome>
  dispose?(): void
  /**
   * 这个会话有常驻的进程（后台子 Agent 在跑），给了 r 时还要它的权限、档和 r 一样（下一问会写进它）；
   * token 是它起的时候给我们 MCP 的令牌（下一问接着用这个，进程退出才收回）
   */
  live?(session: string, r?: Pick<EngineRun, 'omni' | 'effort' | 'appendSystem' | 'mcp' | 'readOnly'>): { token?: string } | null
  /** 停掉这个会话里的一个子 Agent；停不了（进程没了、已经不在跑了）返回 false */
  stopAgent?(session: string, id: string): boolean
  /** 停下这个会话里主 Agent 自己接着说的那一轮（子 Agent 做完以后的报告），子 Agent 不停 */
  stopReply?(session: string): boolean
}

export const LABELS: Record<EngineId, string> = ENGINE_LABEL

const APP = { name: 'canvas-notes', version: '0.0.1' }

function need(id: CliId): string {
  const p = findCli(id)
  if (!p) throw new Error(INSTALL_HINT[id])
  return p
}

const withHistory = (r: EngineRun, fresh: boolean) => (fresh && r.history ? `${r.history}\n\n${r.prompt}` : r.prompt)

const aborted = () => Object.assign(new Error(t('已停止')), { name: 'AbortError' })

/**
 * 没答完（停下、出错、步数到上限）也带上会话号：已经做了的几步、读过的东西都在这个会话里，
 * 用户说「接着做」时接着它聊（以前没答完就不记会话号，下一问开新会话，只补几句「之前聊过的」）
 */
export const sessionOf = (e: unknown): string | undefined => {
  const s = (e as { session?: unknown } | null)?.session
  return typeof s === 'string' && s ? s : undefined
}
const tagSession = <E extends Error>(e: E, session: string | undefined): E => (session ? Object.assign(e, { session }) : e)

// ---------------------------------------------------------------- Claude Code

export const CLAUDE_MODEL = process.env.CN_AI_MODEL || 'claude-opus-5-5'

/** Claude Code 自带的工具只留这三样只读的；dontAsk 下它读不到库外面的文件（不在工作目录里的读会被拒） */
const CLAUDE_READ_TOOLS = ['Read', 'Glob', 'Grep']
/** 自带的写文件、跑命令、上网、开子 Agent 再明着禁一遍（--tools 已经不给了） */
const CLAUDE_DENIED = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task']
/** 全能模式只拿掉问人的那个：软件里没有地方答它的选择题（要问就写在回答里） */
const CLAUDE_OMNI_DENIED = ['AskUserQuestion']
/** Claude Code 自己的、不是在动手的那几步（真跑见过 ToolSearch：用 MCP 工具前先把工具说明拿进来），不报成步骤行 */
const CLAUDE_QUIET = new Set(['ToolSearch'])

/**
 * claude -p 的参数（以 claude --help 为准，2.1.323 核过；2.1.330 照 --help 和空输入试参数再核过一遍，task-m55m7）。mcpConfig：写着我们 MCP 服务和令牌的 json 文件，只在给工具时有。
 *
 * 全能模式（omni；给了 mcp 时要有 mcpConfig，不给 mcp 就不接 MCP）：--permission-mode bypassPermissions（不停下来问，和 --dangerously-skip-permissions 一样），自带工具全给，
 * 只拿掉问人的 AskUserQuestion；不限轮数（和终端里一样，用户随时能停）；系统提示附在 Claude Code 自己的后面（它自己那份教它用好
 * Bash、Write 这些）。设置：AI 对话一个都不读（--setting-sources=）：用户的 CLAUDE.md 是写给终端里干活的 Agent 的（任务看板、
 * 派子 Agent、交付页），有了 Bash 它会真去建任务、派子 Agent；hooks 每问一次都会跑；用户的 MCP（邮件、日历、交易账户）在不问人的
 * 模式下会直接动手。读 PDF 以前照 CN-89 读用户设置，2026-12-12 起也不读（task-9pkxa 已定 8），hooks 照样关掉。两种都 --strict-mcp-config：MCP 只接我们的。
 */
export function claudeArgs(r: Pick<EngineRun, 'system' | 'appendSystem' | 'mcp' | 'model' | 'effort' | 'images' | 'keepSession' | 'readOnly' | 'fork' | 'omni'>, resume?: string, mcpConfig?: string, gate?: string): string[] {
  const omni = !!r.omni && (!r.mcp || !!mcpConfig)
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--model', r.model ?? CLAUDE_MODEL,
    ...(r.appendSystem
      ? // 读 PDF 讲解：留 Claude Code 自己的系统提示，读 PDF 那几条附在后面；一个用户设置都不读（task-9pkxa 已定 8：终端里的 CLAUDE.md
        // 是写给写代码的 AI 的，用户写给画布笔记 AI 的话走设置 › 个性化的自定义指令），hooks 关掉
        ['--append-system-prompt', r.system, '--setting-sources=', '--settings', JSON.stringify({ disableAllHooks: true })]
      : omni
        ? // 全能模式的 AI 对话：留 Claude Code 自己的系统提示，我们的附在后面；一个用户设置都不读
          ['--append-system-prompt', r.system, '--setting-sources=', ...(gate ? ['--settings', gate] : [])]
        : // 不读用户的设置（hooks、权限、插件）
          ['--system-prompt', r.system, '--setting-sources=']),
    // MCP 只接我们给的
    '--strict-mcp-config',
    ...(omni
      ? // 全能模式：不停下来问；自带工具全给，只拿掉问人的那个
        ['--permission-mode', 'bypassPermissions', '--disallowedTools', CLAUDE_OMNI_DENIED.join(',')]
      : // 没明着放行的一律拒绝，不会停下来问
        ['--permission-mode', 'dontAsk', '--disallowedTools', CLAUDE_DENIED.join(',')]),
  ]
  if (omni) {
    // 全能模式不给 mcp（ParaRead）：自带工具照样全给，只是不接 MCP
    if (r.mcp) args.push('--mcp-config', mcpConfig!)
  } else if (r.mcp && mcpConfig) {
    const ours = r.mcp.tools.map((t) => `mcp__${MCP_NAME}__${t}`)
    args.push('--tools', CLAUDE_READ_TOOLS.join(','), '--mcp-config', mcpConfig, '--allowedTools', ours.join(','), '--max-turns', '40')
  } else if (r.readOnly) {
    // 只读翻文件：只给 Read、Glob、Grep，dontAsk 下读不到库外面；找完就完，不留会话
    args.push('--tools', CLAUDE_READ_TOOLS.join(','), '--allowedTools', CLAUDE_READ_TOOLS.join(','), '--max-turns', '30', '--no-session-persistence')
  } else {
    // 只聊天：一个工具都不给，答一次；/ 命令那种不留会话记录，读 PDF 的问答留着好追问
    args.push('--tools', '', '--max-turns', '1')
    if (!r.keepSession) args.push('--no-session-persistence')
  }
  if (r.effort) args.push('--effort', r.effort)
  // 带图：话改成 stream-json 的一条用户消息（图是 image 内容块），见 code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
  if (r.images?.length) args.push('--input-format', 'stream-json')
  if (resume) args.push('--resume', resume)
  // 旁支：从这个会话分叉，另起一个会话号（原来的会话不动）
  if (resume && r.fork) args.push('--fork-session')
  return args
}

/** 带图时从标准输入给的那一行 */
export function claudeImageMessage(text: string, images: EngineImage[]): string {
  const content = [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }))]
  return JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n'
}

/** 我们的 MCP 服务写进一个只有自己能读的临时文件（令牌不放在命令行上，ps 看不到） */
function mcpConfigFile(mcp: NonNullable<EngineRun['mcp']>): { path: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'cn-claude-'))
  const path = join(dir, 'mcp.json')
  const config = { mcpServers: { [MCP_NAME]: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }
  writeFileSync(path, JSON.stringify(config), { mode: 0o600 })
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * 全能模式下 Claude Code 自己写文件前等软件点头（EngineRun.beforeWrite）：这一轮起一个只听本机的小服务，
 * PreToolUse 钩子用 curl 把要写的那一步（JSON 从标准输入来）发过去，软件放行了才回、钩子才结束、它才写。
 * 口令写在只有自己能读的临时文件里（不放在命令行上）；curl 连不上、超时都当放行（钩子出错不挡它写）。返回 --settings 的那段 JSON。
 * 给了 tool（EngineRun.beforeTool）：跑命令那几步也先问，不放行的回一段 PreToolUse 的 JSON（permissionDecision deny + 原因），
 * 钩子把它原样打到标准输出，Claude Code 就不做这一步、把原因交给 AI（bypassPermissions 下钩子照样管用）
 * hooks：问的时候才读（常驻进程里每一问换成这一问的，claude-proc.ts）；管哪几步照起的时候给没给 tool 定
 */
export const GATE_TOOLS = 'Write|Edit|MultiEdit|NotebookEdit'
/** 给了 beforeTool 时钩子管的那几步：写文件的几样 + 跑命令 */
export const GATE_ALL_TOOLS = 'Bash|Write|Edit|MultiEdit|NotebookEdit'
export async function writeGate(before?: (path: string) => Promise<void>, tool?: EngineRun['beforeTool'], hooks: GateHooks = { write: before, tool }): Promise<{ settings: string; close(): void }> {
  const secret = randomBytes(18).toString('hex')
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${secret}`) {
      res.statusCode = 403
      return void res.end()
    }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => {
      if (body.length < 4_000_000) body += c
    })
    req.on('end', () => {
      let path = ''
      let hook: { tool_name?: unknown; tool_input?: Record<string, unknown>; tool_use_id?: unknown } = {}
      try {
        hook = JSON.parse(body) as typeof hook
        const p = hook.tool_input?.file_path ?? hook.tool_input?.notebook_path
        if (typeof p === 'string') path = p
      } catch {
        // 不是钩子的 JSON：照放行
      }
      const name = typeof hook.tool_name === 'string' ? hook.tool_name : ''
      // 先问能不能做（手机点头），能做再等别的对话写完同一个文件
      const ask = hooks.tool
      const asked = ask && name ? ask(name, hook.tool_input ?? {}, typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined) : Promise.resolve(null)
      asked.then(
        async (deny) => {
          if (deny) {
            const out = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: deny } })
            res.setHeader('content-type', 'application/json')
            return void res.end(out)
          }
          // 等不到（这一轮停下了）也回：停下时命令行进程已经被结束，回不回都一样
          const write = hooks.write
          if (path && write) await write(path).catch(() => undefined)
          res.end()
        },
        // 问出了错：不做（宁可不做，也不在没点头时动手）；不翻：交给 AI 的原因
        () => res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Mac 那边没问成，这一步没做' } })),
      )
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const port = (server.address() as AddressInfo).port
  const dir = mkdtempSync(join(tmpdir(), 'cn-gate-'))
  const auth = join(dir, 'auth')
  writeFileSync(auth, `Authorization: Bearer ${secret}`, { mode: 0o600 })
  // 只写文件那几步：回的话扔掉；带 tool 时回的话（不放行的 JSON）就是钩子的输出
  const command = tool ? `curl -s -m 3600 -X POST -H @'${auth}' --data-binary @- http://127.0.0.1:${port}/; exit 0` : `curl -s -m 3600 -X POST -H @'${auth}' --data-binary @- http://127.0.0.1:${port}/ >/dev/null; exit 0`
  const settings = JSON.stringify({ hooks: { PreToolUse: [{ matcher: tool ? GATE_ALL_TOOLS : GATE_TOOLS, hooks: [{ type: 'command', command, timeout: 3600 }] }] } })
  return {
    settings,
    close: () => {
      server.close()
      server.closeAllConnections()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** command、prefix 只在测试里给（假的 claude） */
/**
 * 常驻进程起的时候定死的那几样：全能模式、想多久、附在 Claude Code 自己的系统提示后面还是整个换掉、接不接我们的 MCP。
 * 下一问的不一样（用户关了全能模式、换了档）就不进这个进程：另起一个照新参数的接着同一段会话，旧的只留给还在跑的子 Agent
 */
export const claudeSig = (r: Pick<EngineRun, 'omni' | 'effort' | 'appendSystem' | 'mcp' | 'readOnly'>) => JSON.stringify([!!r.omni && !r.readOnly, r.effort ?? '', !!r.appendSystem, !!r.mcp])

/** command、prefix 只在测试里给（假的 claude） */
export function claudeEngine(command?: string, prefix: string[] = []): Engine {
  /** 全能模式的常驻进程（会话号 →）：后台子 Agent 在跑时下一问写进它（权限、档对得上的话） */
  const lives = new Map<string, ClaudeProc>()
  /** 还活着的全部进程（换了参数退下来的也在：停掉它派的子 Agent 时找它） */
  const procs = new Set<ClaudeProc>()
  const liveOf = (session: string | undefined) => {
    const p = session ? lives.get(session) : undefined
    return p?.open ? p : null
  }
  return {
    id: 'claude',
    label: LABELS.claude,
    dispose() {
      for (const p of procs) p.kill()
    },
    live(session, r) {
      const p = liveOf(session)
      return p && (!r || p.sig === claudeSig(r)) ? { ...(p.mcpToken ? { token: p.mcpToken } : {}) } : null
    },
    stopAgent(_session, id) {
      for (const p of procs) if (p.has(id)) return p.stopAgent(id)
      return false
    },
    stopReply(session) {
      for (const p of procs) if (p.session === session && p.stopReply()) return true
      return false
    },
    async run(r) {
      const exe = command ?? need('claude')
      // 全能模式：一段对话一个常驻进程（后台子 Agent 跑完为止、跑的时候能接着问）；旁支是另起一个会话，不进主对话的进程
      const live = !!r.omni && !r.readOnly
      // 全能模式关着、给了收件箱（能立即发送，task-irkps）：也用 stream-json 起，这一问（连同插话）答完再关标准输入
      const stream = live || (!!r.inbox && !!r.mcp && !r.readOnly)
      const content = (text: string) => (r.images?.length ? JSON.parse(claudeImageMessage(text, r.images)).message.content : text)
      const sig = claudeSig(r)
      const cur = !r.fork ? liveOf(r.session) : null
      if (cur && cur.sig === sig) {
        if (cur.busy) throw new Error(t('这段对话上一问还没答完，等它答完或者先停下'))
        return cur.send(r, content(r.prompt))
      }
      if (cur) {
        // 用户关了全能模式、换了档：这一问另起一个照新参数的进程接着同一段会话（--resume）；
        // 旧的那个不再接新的一问，只留给还在跑的子 Agent（它们照派它时的权限跑完），做完就退
        if (cur.busy) throw new Error(t('这段对话上一问还没答完，等它答完或者先停下'))
        lives.delete(r.session!)
        cur.retire()
      }
      // 上一问的常驻进程正在收尾（标准输入关了还没退、没有在跑的子 Agent）：等它退了再 --resume，不然两个进程写同一个会话
      const old = r.session ? lives.get(r.session) : undefined
      if (old && !old.closed && !old.retired) await old.exited
      const once = async (resume: string | undefined): Promise<EngineOutcome> => {
        const config = r.mcp ? mcpConfigFile(r.mcp) : null
        const hooks: GateHooks = { write: r.beforeWrite, tool: r.beforeTool }
        // 全能模式的 AI 对话：自己写文件前等软件点头（同一个文件同一时间只让一段对话写）
        const gate = r.omni && (r.beforeWrite || r.beforeTool) && !r.appendSystem && (!r.mcp || config) ? await writeGate(r.beforeWrite, r.beforeTool, hooks) : null
        const args = [...prefix, ...claudeArgs(r, resume, config?.path, gate?.settings)]
        if (stream && !args.includes('--input-format')) args.push('--input-format', 'stream-json')
        // 写进去的用户消息读到时回显（立即发送的那句据此写「第 N 步后」）
        if (stream) args.push('--replay-user-messages')
        const text = withHistory(r, !resume)
        const p = new ClaudeProc({
          exe,
          args,
          cwd: r.cwd,
          live,
          stream,
          sig,
          hooks,
          ...(r.model ? { model: r.model } : {}),
          ...(r.mcp ? { mcpToken: r.mcp.token } : {}),
          cleanup: () => {
            config?.remove()
            gate?.close()
            for (const [k, v] of lives) if (v === p) lives.delete(k)
            procs.delete(p)
          },
        })
        procs.add(p)
        if (live) p.onSession = (id) => lives.set(id, p)
        try {
          return await p.send(r, stream ? content(text) : r.images?.length ? claudeImageMessage(text, r.images) : text)
        } finally {
          // 一问一答：进程退出时已经收拾过；常驻的等它退出时收拾
          if (!live) await p.exited
        }
      }
      if (!r.session) return once(undefined)
      try {
        return await once(r.session)
      } catch (e) {
        // 会话找不到了（清过 ~/.claude）：从头开一个，补上最近几轮
        if (r.signal.aborted || !/No conversation found|session|conversation/i.test(String((e as Error).message))) throw e
        return once(undefined)
      }
    },
  }
}

// ---------------------------------------------------------------- Codex

/**
 * 全能模式关着时 Codex 自带的这几样关掉（app-server 进程的 -c；codex 0.163.0 的 `codex features list` 核过，不认识的键 Codex 只警告、照样起来）：
 * 跑命令（shell_tool）、上网搜（web_search）、ChatGPT 的 apps 连接器、浏览器和电脑操作、子 Agent。沙箱另外是只读的
 */
export const CODEX_LOCKED = [
  '-c', 'features.shell_tool=false',
  '-c', 'web_search="disabled"',
  '-c', 'features.apps=false',
  '-c', 'features.browser_use=false',
  '-c', 'features.in_app_browser=false',
  '-c', 'features.computer_use=false',
  '-c', 'features.multi_agent=false',
]

/**
 * 批准方式（AskForApproval，codex 0.163.0 的 generate-ts 核过）：平常 never（不问人）；全能模式又给了 beforeTool（手机全能模式、画布今日）时
 * untrusted：沙箱照旧 danger-full-access，但每跑一行命令（ls 也问，0.163.0 真跑核过）、每改一次文件都先发
 * item/commandExecution/requestApproval、item/fileChange/requestApproval 来要批准，我们按 stepDanger 放行或拒（decline：这一步不做，接着往下答）。
 * on-request 不行：danger-full-access 下它几乎不来问
 */
export const codexApproval = (r: Pick<EngineRun, 'omni' | 'beforeTool'>) => (r.omni && r.beforeTool ? 'untrusted' : 'never')

/**
 * app-server 的 thread/start、resume、fork 一起带的：全能模式 danger-full-access + 上网搜 live；关着只读沙箱、上网搜关掉
 * （线程上也写一遍：全能模式里开的线程换到关着时接着用，不带着 live）。批准方式见 codexApproval（turn/start 上每问再带一遍）
 */
function codexThreadOpts(r: EngineRun) {
  return r.omni
    ? { cwd: r.cwd, sandbox: 'danger-full-access', approvalPolicy: codexApproval(r), config: { web_search: 'live' }, developerInstructions: r.system }
    : { cwd: r.cwd, sandbox: 'read-only', approvalPolicy: 'never', config: { web_search: 'disabled' }, developerInstructions: r.system }
}

/** app-server 的一条（item/started、item/completed 里的 item）换成一步；我们 MCP 的、不是动手的（说话、想）不算 */
export function codexStep(item: Record<string, unknown> | undefined, done: boolean): EngineStep | null {
  if (!item || typeof item.id !== 'string') return null
  const st = typeof item.status === 'string' ? item.status : done ? 'completed' : 'inProgress'
  const status = !done ? 'run' : st === 'failed' || st === 'declined' ? 'err' : 'ok'
  const base = { id: item.id, status } as const
  switch (item.type) {
    case 'commandExecution': {
      const command = Array.isArray(item.command) ? item.command.join(' ') : String(item.command ?? '')
      const code = typeof item.exitCode === 'number' ? item.exitCode : 0
      if (done && status === 'ok' && code !== 0) return { ...base, status: 'err', tool: 'Bash', input: { command }, detail: t('退出码 {n}', { n: code }) }
      return { ...base, tool: 'Bash', input: { command }, ...(status === 'err' ? { detail: st === 'declined' ? t('未允许') : t('运行失败') } : {}) }
    }
    case 'fileChange': {
      const changes = (Array.isArray(item.changes) ? item.changes : []) as { path?: string; kind?: { type?: string } }[]
      const first = changes[0]
      const tool = first?.kind?.type === 'add' ? 'Write' : first?.kind?.type === 'delete' ? 'Delete' : 'Edit'
      // 一次改好几个文件：步骤行写第一个，paths 是全部（这一轮结束时分清哪些是 AI 改的）
      const paths = changes.flatMap((c) => (typeof c.path === 'string' && c.path ? [c.path] : []))
      return { ...base, tool, input: { file_path: first?.path ?? '', ...(paths.length > 1 ? { paths } : {}) }, ...(status === 'err' ? { detail: st === 'declined' ? t('未允许') : t('修改失败') } : {}) }
    }
    case 'webSearch':
      return { ...base, tool: 'WebSearch', input: { query: String(item.query ?? '') } }
    case 'mcpToolCall':
      if (item.server === MCP_NAME) return null
      return { ...base, tool: 'Mcp', input: { server: String(item.server ?? ''), tool: String(item.tool ?? '') } }
    case 'collabAgentToolCall':
      return { ...base, tool: 'Task', input: { description: String(item.prompt ?? '') } }
    case 'imageView':
      return { ...base, tool: 'Read', input: { file_path: String(item.path ?? '') } }
    default:
      return null
  }
}

/** command 只在测试里给（假的 app-server） */
export function codexEngine(command?: string, prefix: string[] = []): Engine {
  let proc: RpcProcess | null = null
  let starting: Promise<RpcProcess> | null = null
  let mcpKey = ''
  const live = new Set<string>()
  /** 正在答、给了 beforeTool 的那几个线程：审批请求按 threadId 找到这一问 */
  const gates = new Map<string, { ask: NonNullable<EngineRun['beforeTool']>; root: string }>()
  /**
   * 没选模型时用哪个：这个进程 model/list 里标着默认的那个（isDefault）。不再交给 ~/.codex/config.toml 的 model：
   * 用户配置里写的模型换了登录方式可能用不了（gpt-6-astra 用 ChatGPT 账号登录报 400，调研 41mi），model/list 列的是这个账号能用的
   */
  const defaults = new WeakMap<RpcProcess, Promise<string | undefined>>()
  const defaultModel = (p: RpcProcess) => {
    let d = defaults.get(p)
    if (!d) {
      d = codexModels(p)
        .then((all) => all.find((m) => m.isDefault === true && typeof m.model === 'string')?.model as string | undefined)
        // 老版本没有 model/list：照旧用 Codex 自己的默认
        .catch(() => undefined)
      defaults.set(p, d)
    }
    return d
  }

  async function ensure(cwd: string, mcp: EngineRun['mcp'], omni: boolean): Promise<RpcProcess> {
    // 全能模式开关换了：进程按新参数重起（关掉的功能是进程级的）；线程在磁盘上，接着 thread/resume
    const key = `${mcp ? `${mcp.url} ${mcp.token}` : ''}|${omni ? 'omni' : 'locked'}`
    const sameMode = mcpKey.endsWith(`|${omni ? 'omni' : 'locked'}`)
    // 只聊天（不给 MCP）时，同一种模式下已经开着的进程直接用
    if (proc && !proc.closed && (key === mcpKey || (!mcp && sameMode))) return proc
    if (starting && key === mcpKey && !proc?.closed) return starting
    proc?.close()
    proc = null
    live.clear()
    mcpKey = key
    starting = (async () => {
      // 只接我们的 MCP（不带用户自己配的那些）；我们的工具不用再批（approvalPolicy=never 时要批的会被直接拒掉）
      const servers = mcp
        ? `mcp_servers={${MCP_NAME}={url="${mcp.url}",bearer_token_env_var="CN_MCP_TOKEN",default_tools_approval_mode="approve"}}`
        : 'mcp_servers={}'
      const args = [...prefix, 'app-server', '-c', servers, ...(omni ? [] : CODEX_LOCKED)]
      if (process.env.CN_CODEX_MODEL) args.push('-c', `model="${process.env.CN_CODEX_MODEL}"`)
      const p = new RpcProcess(command ?? need('codex'), args, { cwd, env: cliEnv(mcp ? { CN_MCP_TOKEN: mcp.token } : {}) }, false)
      // 改文件的审批请求只带 itemId，改哪些文件在它前面那条 item/started 里：先记下来（同一个进程的消息按先后到）
      const items = new Map<string, Record<string, unknown>>()
      p.onNotification((m, params) => {
        const it = params.item as Record<string, unknown> | undefined
        if (typeof it?.id !== 'string') return
        if (m === 'item/started' && it.type === 'fileChange') items.set(it.id, it)
        else if (m === 'item/completed') items.delete(it.id)
      })
      p.onRequest(async (method, params) => {
        // 我们的工具不用再问；Codex 自己要写文件、跑命令：关着一律不许，全能模式放行（给了 beforeTool 的那一问先按它判）
        if (method === 'mcpServer/elicitation/request') return params.serverName === MCP_NAME || omni ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null }
        const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval'
        if (legacy || method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
          const [yes, no] = legacy ? ['approved', 'denied'] : ['accept', 'decline']
          const gate = omni ? gates.get(String(params.threadId ?? params.conversationId ?? '')) : undefined
          if (!gate) return { decision: omni ? yes : no }
          const id = String(params.itemId ?? params.callId ?? '')
          return { decision: (await passGate(codexGate(method, params, items.get(id), gate.root), gate.ask, id || undefined)) ? yes : no }
        }
        throw new Error(`不支持 ${method}`) // 不翻：回给 AI 进程的协议错误
      })
      await p.request('initialize', { clientInfo: { name: APP.name, title: APP.name, version: APP.version }, capabilities: null })
      p.notify('initialized', undefined)
      proc = p
      void p.exited.then(() => (starting = null))
      return p
    })().catch((e) => {
      starting = null
      throw e
    })
    return starting
  }

  return {
    id: 'codex',
    label: LABELS.codex,
    dispose: () => proc?.close(),
    async run(r) {
      const p = await ensure(r.cwd, r.mcp, !!r.omni)
      const model = r.model || (process.env.CN_CODEX_MODEL ? undefined : await defaultModel(p))
      const opts = { ...codexThreadOpts(r), ...(model ? { model } : {}) }
      let threadId: string | undefined
      let fresh = false
      if (r.fork && r.session) {
        // 旁支：从主对话的线程整段分叉出一个新线程（找不到那个线程就开新的，补上那一轮）
        threadId = await p
          .request<{ thread: { id: string } }>('thread/fork', { threadId: r.session, ...opts })
          .then((x) => x.thread.id)
          .catch(() => undefined)
      } else {
        threadId = r.session && live.has(r.session) ? r.session : undefined
        if (!threadId && r.session) {
          threadId = await p
            .request<{ thread: { id: string } }>('thread/resume', { threadId: r.session, ...opts })
            .then((x) => x.thread.id)
            .catch(() => undefined)
        }
      }
      if (!threadId) {
        const t = await p.request<{ thread: { id: string } }>('thread/start', opts)
        threadId = t.thread.id
        fresh = true
      }
      live.add(threadId)
      if (r.omni && r.beforeTool) gates.set(threadId, { ask: r.beforeTool, root: r.cwd })
      let text = ''
      let turnId: string | null = null
      // 立即发送（task-irkps）：答着时再 turn/start 一次，并进正在答的这一轮（返回同一个 turn id）；这一轮刚好结束了就是新的一轮，接着等它。
      // open：还没答完的几轮；asking：发出去还没回的 turn/start；waiting：发出去还没报 userMessage 的插话（话 → 编号）
      const open = new Set<string>()
      const ended = new Set<string>()
      let asking = 0
      let finished = false
      const waiting: { id: string; text: string }[] = []
      let settle: (() => void) | null = null
      const tryFinish = () => {
        if (open.size || asking || !turnId) return
        finished = true
        settle?.()
      }
      const done = new Promise<void>((resolve, reject) => {
        settle = () => (off(), resolve())
        const off = p.onNotification((method, params) => {
          if (params.threadId !== threadId) return
          // 插话那一句到了模型那里（userMessage 开始）：AI 读到了（按话认，第一问自己的那条不认）
          if (method === 'item/started' && (params.item as { type?: string })?.type === 'userMessage' && waiting.length) {
            const said = JSON.stringify((params.item as { content?: unknown }).content ?? '')
            const i = waiting.findIndex((w) => said.includes(JSON.stringify(w.text).slice(1, -1)))
            if (i >= 0) r.inbox?.seen(waiting.splice(i, 1)[0]!.id)
            return
          }
          if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
            text += params.delta
            r.onText(params.delta)
          } else if (method === 'item/started' && (params.item as { type?: string })?.type === 'agentMessage' && text && !text.endsWith('\n\n')) {
            text += '\n\n'
            r.onText('\n\n')
          } else if ((method === 'item/started' || method === 'item/completed') && r.onStep) {
            const step = codexStep(params.item as Record<string, unknown> | undefined, method === 'item/completed')
            if (step) r.onStep(step)
          } else if (method === 'error' && !params.willRetry) {
            off()
            reject(new Error(t('Codex 出错：{error}', { error: (params.error as { message?: string })?.message ?? t('未知原因') })))
          } else if (method === 'turn/completed') {
            const turn = params.turn as { id?: string; status?: string; error?: { message?: string } | null }
            if (turn.status === 'failed') {
              off()
              finished = true
              return reject(new Error(t('Codex 未完成回答：{error}', { error: turn.error?.message ?? '' })))
            }
            if (turn.id) {
              open.delete(turn.id)
              ended.add(turn.id)
            } else open.clear()
            // 停下了不再等插话那一轮
            if (r.signal.aborted) open.clear()
            tryFinish()
          }
        })
        void p.exited.then(() => {
          off()
          reject(new Error(t('Codex 已退出：{error}', { error: p.lastError.split('\n').slice(-2).join(' ') })))
        })
      })
      const stop = () => {
        for (const id of open.size ? open : turnId ? [turnId] : []) void p.request('turn/interrupt', { threadId, turnId: id }).catch(() => undefined)
      }
      r.signal.addEventListener('abort', stop)
      // 模型、effort 只管这一问（turn/start 的覆盖也管这个线程后面几问，所以每问都带上选的）
      // 批准方式也每问带上：turn/start 的覆盖管这个线程后面几问（手机上问过一次 untrusted，Mac 上接着问不能还来要批准）；
      // 插话那几次照样带（并进这一轮时 Codex 不理这几项；这一轮刚结束时它开新的一轮，批准方式、模型和这一问一样，每一步照旧过检查）
      const turnOpts = { approvalPolicy: r.omni ? codexApproval(r) : 'never', ...(model ? { model } : {}), ...(r.effort ? { effort: r.effort } : {}) }
      const pump = () => {
        if (finished || r.signal.aborted || !turnId || !r.inbox) return
        for (const it of r.inbox.take()) {
          waiting.push(it)
          asking++
          void p
            .request<{ turn: { id: string } }>('turn/start', { threadId, input: [{ type: 'text', text: it.text, text_elements: [] }, ...(it.images ?? []).map((i) => ({ type: 'localImage', path: i.path }))], ...turnOpts })
            .then((x) => {
              if (!ended.has(x.turn.id)) open.add(x.turn.id)
            })
            .catch(() => undefined)
            .finally(() => {
              asking--
              tryFinish()
            })
        }
      }
      const offInbox = r.inbox?.on(pump)
      try {
        const input: unknown[] = [{ type: 'text', text: withHistory(r, fresh), text_elements: [] }, ...(r.images ?? []).map((i) => ({ type: 'localImage', path: i.path }))]
        const t = await p.request<{ turn: { id: string } }>('turn/start', { threadId, input, ...turnOpts })
        turnId = t.turn.id
        if (!ended.has(turnId)) open.add(turnId)
        if (r.signal.aborted) stop()
        pump()
        tryFinish()
        await done
        // 答过的插话没报 userMessage 的（老版本）：这时补报读到了
        for (const w of waiting.splice(0)) r.inbox?.seen(w.id)
      } catch (e) {
        throw tagSession(e as Error, threadId)
      } finally {
        offInbox?.()
        finished = true
        r.signal.removeEventListener('abort', stop)
        if (gates.get(threadId)?.ask === r.beforeTool) gates.delete(threadId)
      }
      if (r.signal.aborted) throw tagSession(aborted(), threadId)
      return { text: text.trim(), session: threadId }
    },
  }
}

/** model/list 里用得到的几样（codex 0.163.0 的 `codex app-server generate-ts` 核过） */
interface CodexModel {
  model?: unknown
  displayName?: unknown
  hidden?: unknown
  isDefault?: unknown
  defaultReasoningEffort?: unknown
  supportedReasoningEfforts?: { reasoningEffort?: unknown }[]
}

/** 一个已经 initialize 过的 app-server 的 model/list（翻页取全，最多 10 页） */
async function codexModels(p: RpcProcess): Promise<CodexModel[]> {
  const all: CodexModel[] = []
  let cursor: string | null = null
  for (let page = 0; page < 10; page++) {
    const r: { data?: unknown; nextCursor?: unknown } = await p.request('model/list', { includeHidden: false, ...(cursor ? { cursor } : {}) }, 15_000)
    if (Array.isArray(r.data)) all.push(...(r.data as CodexModel[]))
    cursor = typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : null
    if (!cursor) break
  }
  return all
}

/**
 * Codex 有哪些模型（CN-91）：另起一个 app-server 问 model/list（翻页取全，藏起来的不要），每个模型带它认的几档 effort 和默认档，默认的那个排第一。
 * 问不到就报错，调用的地方退回只有「Codex 默认模型」一项。command、prefix 只在测试里给（假的 app-server）
 */
export async function codexModelList(command?: string, prefix: string[] = []): Promise<ModelOption[]> {
  const p = new RpcProcess(command ?? need('codex'), [...prefix, 'app-server', '-c', 'mcp_servers={}'], { cwd: homedir(), env: cliEnv() }, false)
  try {
    await p.request('initialize', { clientInfo: { name: APP.name, title: APP.name, version: APP.version }, capabilities: null }, 15_000)
    p.notify('initialized', undefined)
    return (await codexModels(p))
      .filter((m) => typeof m.model === 'string' && m.model && m.hidden !== true)
      .sort((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true))
      .map((m) => ({
        id: m.model as string,
        label: typeof m.displayName === 'string' && m.displayName ? m.displayName : (m.model as string),
        efforts: (m.supportedReasoningEfforts ?? []).flatMap((e) => (typeof e?.reasoningEffort === 'string' ? [effortOption(e.reasoningEffort)] : [])),
        ...(typeof m.defaultReasoningEffort === 'string' ? { defaultEffort: m.defaultReasoningEffort } : {}),
      }))
  } finally {
    p.close()
  }
}

// ---------------------------------------------------------------- ACP（Gemini、OpenCode）

interface AcpOptions {
  id: 'gemini' | 'opencode'
  /** 出错时说的名字（软件自带的 OpenCode 替一把 Key 跑时写「Claude API」，task-587os）；不给是这家命令行的名字 */
  label?: string
  /** 开进程前先看看登录了没有；没登录返回 false，免得等它超时 */
  loggedIn?(): boolean
  /** 只在测试里给（假的 ACP 程序） */
  command?: string
  /** mode：全能关着 / 全能不问 / 全能每步来问（批准方式、权限设置是进程级的，一种模式一个进程，见 AcpMode） */
  args(cwd: string, mode: AcpMode): string[]
  env?(mode: AcpMode): Record<string, string>
  /** 进程退出以后收拾（args 是起它时给的参数：删掉那一份策略文件） */
  cleanup?(args: string[]): void
  /** 会话开不了时的说法（多半是没登录） */
  loginHint: string
}

/** 我们 MCP 工具的名字（ACP 的权限请求、步骤里认出是我们的） */
const OURS = /canvas|board_|web_|doc_|note_|notes_list|folder_|list_recent|search_notes|read_note|list_tasks/

/** ACP 的 tool_call 换成一步（kind 照 ACP 规范：read、edit、delete、move、search、execute、think、fetch、other）；我们 MCP 的、想的那几步不算 */
export function acpStep(u: { toolCallId?: string; title?: string; kind?: string; rawInput?: unknown; locations?: { path?: string }[] }): Omit<EngineStep, 'status'> | null {
  if (!u.toolCallId || u.kind === 'think' || OURS.test(u.title ?? '')) return null
  const raw = (u.rawInput && typeof u.rawInput === 'object' ? u.rawInput : {}) as Record<string, unknown>
  const str = (...v: unknown[]) => String(v.find((x) => typeof x === 'string' && x) ?? '')
  const path = str(u.locations?.[0]?.path, raw.file_path, raw.filePath, raw.path, raw.absolute_path)
  const all = (u.locations ?? []).flatMap((l) => (typeof l.path === 'string' && l.path ? [l.path] : []))
  const paths = all.length > 1 ? { paths: all } : {}
  const id = u.toolCallId
  switch (u.kind) {
    case 'execute':
      return { id, tool: 'Bash', input: { command: str(raw.command, u.title) } }
    case 'read':
      return { id, tool: 'Read', input: { file_path: path || str(u.title) } }
    case 'edit':
      return { id, tool: 'Edit', input: { file_path: path || str(u.title), ...paths } }
    case 'delete':
      return { id, tool: 'Delete', input: { file_path: path || str(u.title), ...paths } }
    case 'move':
      // 挪到哪没写在这里：说不清碰了哪些文件，结束时当成跑过命令
      return { id, tool: 'Move', input: { file_path: path || str(u.title), ...paths } }
    case 'search':
      return raw.query && !raw.pattern ? { id, tool: 'WebSearch', input: { query: str(raw.query) } } : { id, tool: 'Grep', input: { pattern: str(raw.pattern, raw.query, u.title) } }
    case 'fetch':
      return { id, tool: 'WebFetch', input: { url: str(raw.url, raw.prompt, u.title) } }
    default:
      return { id, tool: str(u.title) || 'other', input: {} }
  }
}

/**
 * 一个 ACP 会话怎么换模型、effort（task-m55m7）：会话开的时候 session/new 回的。
 * 新写法 configOptions（ACP 的 Session Config Options，agentclientprotocol.com/protocol/v1/session-config-options；OpenCode）：
 * 类别 model、thought_level 的那两项，用 session/set_config_option 换；旧写法 models（Gemini CLI 还在用）用 session/set_model 换。
 * 都没有的换不了。first 是开的时候的（选回「默认模型」时换回它），now 是现在的
 */
interface AcpModelState {
  via: 'config' | 'models' | null
  modelOpt?: string
  effortOpt?: string
  efforts: string[]
  first: { model?: string; effort?: string }
  now: { model?: string; effort?: string }
}

type ConfigOption = { id?: unknown; category?: unknown; currentValue?: unknown; options?: unknown }

/** session/new、set_config_option 回的 configOptions 读成模型、effort 那两项 */
function readConfig(list: unknown): { modelOpt?: string; model?: string; effortOpt?: string; effort?: string; efforts: string[] } {
  const opts = Array.isArray(list) ? (list as ConfigOption[]) : []
  const m = opts.find((x) => x?.category === 'model')
  const e = opts.find((x) => x?.category === 'thought_level')
  const values = (x: ConfigOption | undefined) => (Array.isArray(x?.options) ? (x.options as { value?: unknown }[]).flatMap((v) => (typeof v?.value === 'string' ? [v.value] : [])) : [])
  return {
    ...(typeof m?.id === 'string' ? { modelOpt: m.id } : {}),
    ...(typeof m?.currentValue === 'string' ? { model: m.currentValue } : {}),
    ...(typeof e?.id === 'string' ? { effortOpt: e.id } : {}),
    ...(typeof e?.currentValue === 'string' ? { effort: e.currentValue } : {}),
    efforts: values(e),
  }
}

export function acpModelState(r: { configOptions?: unknown; models?: unknown }): AcpModelState {
  if (Array.isArray(r.configOptions)) {
    const c = readConfig(r.configOptions)
    const at = { ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}) }
    return { via: c.modelOpt ? 'config' : null, ...(c.modelOpt ? { modelOpt: c.modelOpt } : {}), ...(c.effortOpt ? { effortOpt: c.effortOpt } : {}), efforts: c.efforts, first: at, now: { ...at } }
  }
  const cur = (r.models as { currentModelId?: unknown } | undefined)?.currentModelId
  const at = typeof cur === 'string' ? { model: cur } : {}
  return { via: r.models ? 'models' : null, efforts: [], first: at, now: { ...at } }
}

/**
 * ACP 进程按哪种模式起（批准方式、权限设置是进程级的）：locked 全能关着；omni 全能、不问（Mac 桌面）；
 * ask 全能、每一步来要批准，我们按 beforeTool 判（手机全能模式、画布今日：给了 beforeTool）
 */
export type AcpMode = 'locked' | 'omni' | 'ask'
export const acpMode = (r: Pick<EngineRun, 'omni' | 'beforeTool'>): AcpMode => (!r.omni ? 'locked' : r.beforeTool ? 'ask' : 'omni')

/** 一种模式的那个进程和它的会话 */
interface AcpSlot {
  proc: RpcProcess | null
  ready: Promise<RpcProcess> | null
  live: Set<string>
  /** 每个会话的模型、effort 现在是什么、怎么换 */
  modelStates: Map<string, AcpModelState>
  /** 每个会话现在这一轮把字交给谁 */
  sinks: Map<string, (delta: string) => void>
  /** 每个会话现在这一轮的步骤交给谁 */
  stepSinks: Map<string, (u: Record<string, unknown>) => void>
  /** ask 模式下每个会话这一轮的 beforeTool（权限请求按 sessionId 找到这一问） */
  gates: Map<string, { ask: NonNullable<EngineRun['beforeTool']>; root: string }>
  /** 还没做完的每一步最近一次报的样子（OpenCode 的权限请求里没有 cwd，在它前面那条 tool_call_update 里） */
  calls: Map<string, AcpCall>
  /** 正在答的几问（在答的进程换模式时不关） */
  busy: number
}

/** 在动手的那几种：标题里碰巧有 canvas、note_ 也不能当成我们 MCP 的工具放行 */
const ACTING = new Set(['execute', 'edit', 'delete', 'move'])

export function acpEngine(o: AcpOptions): Engine {
  const label = o.label ?? LABELS[o.id]
  const gateOf = o.id === 'gemini' ? geminiGate : opencodeGate
  const slots = new Map<AcpMode, AcpSlot>()
  const slotOf = (mode: AcpMode): AcpSlot => {
    let s = slots.get(mode)
    if (!s) slots.set(mode, (s = { proc: null, ready: null, live: new Set(), modelStates: new Map(), sinks: new Map(), stepSinks: new Map(), gates: new Map(), calls: new Map(), busy: 0 }))
    return s
  }
  const closeSlot = (s: AcpSlot) => {
    s.proc?.close()
    s.proc = null
    s.ready = null
    s.live.clear()
    s.modelStates.clear()
    s.calls.clear()
  }

  /** 这一问要的模型、effort 和会话现在的不一样就换（没选的换回开会话时的）；换不了的说清楚 */
  async function applyModel(p: RpcProcess, st: AcpModelState | undefined, sessionId: string, r: EngineRun) {
    if (!st?.via) return
    const want = r.model || st.first.model
    if (want && want !== st.now.model) {
      try {
        if (st.via === 'config') {
          const res = await p.request<{ configOptions?: unknown }>('session/set_config_option', { sessionId, configId: st.modelOpt, value: want })
          const c = readConfig(res?.configOptions)
          st.effortOpt = c.effortOpt
          st.efforts = c.efforts
          st.now = { model: c.model ?? want, ...(c.effort ? { effort: c.effort } : {}) }
          // 换了模型，它这个模型开的时候的那一档就是「默认档」
          st.first = { ...st.first, ...(c.effort ? { effort: c.effort } : {}) }
        } else {
          await p.request('session/set_model', { sessionId, modelId: want })
          st.now = { model: want }
        }
      } catch (e) {
        throw new Error(t('{name} 无法切换到模型 {model}：{error}', { name: label, model: want, error: (e as Error).message }))
      }
    }
    if (st.via !== 'config' || !st.effortOpt) return
    const effort = r.effort && st.efforts.includes(r.effort) ? r.effort : st.first.effort
    if (!effort || effort === st.now.effort) return
    await p.request('session/set_config_option', { sessionId, configId: st.effortOpt, value: effort }).catch((e) => {
      throw new Error(t('{name} 无法切换推理强度 {effort}：{error}', { name: label, effort, error: (e as Error).message }))
    })
    st.now = { ...st.now, effort }
  }

  async function ensure(cwd: string, mode: AcpMode): Promise<RpcProcess> {
    const s = slotOf(mode)
    // 换了模式：别的模式的进程这会儿没在答就关掉（照旧一家一个进程，会话跟着进程没了，下一问开新会话、补上最近几轮）；
    // 在答的不打断（Mac 右栏正答着、手机来一问要点头的，两个进程各答各的）
    for (const [m, other] of slots) if (m !== mode && other.busy === 0 && (other.proc || other.ready)) closeSlot(other)
    if (s.proc && !s.proc.closed) return s.proc
    if (s.ready && !s.proc?.closed) return s.ready
    s.live.clear()
    s.modelStates.clear()
    s.calls.clear()
    const ready: Promise<RpcProcess> = (async () => {
      const args = o.args(cwd, mode)
      const p = new RpcProcess(o.command ?? need(o.id), args, { cwd, env: cliEnv(o.env?.(mode) ?? {}) })
      void p.exited.then(() => o.cleanup?.(args))
      p.onNotification((method, params) => {
        if (method !== 'session/update') return
        const u = params.update as { sessionUpdate?: string; content?: { type?: string; text?: string } }
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && u.content.text) s.sinks.get(String(params.sessionId))?.(u.content.text)
        else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
          const c = u as AcpCall & { status?: string }
          if (c.toolCallId) {
            const prev = s.calls.get(c.toolCallId)
            if (c.status === 'completed' || c.status === 'failed') s.calls.delete(c.toolCallId)
            else s.calls.set(c.toolCallId, { ...prev, ...c, rawInput: { ...(prev?.rawInput as object | undefined), ...(c.rawInput as object | undefined) } })
          }
          s.stepSinks.get(String(params.sessionId))?.(u as Record<string, unknown>)
        }
      })
      p.onRequest(async (method, params) => {
        if (method !== 'session/request_permission') throw new Error(`不支持 ${method}`) // 不翻：回给 AI 进程的协议错误
        const call = (params.toolCall ?? {}) as AcpCall
        const options = (params.options ?? []) as { optionId: string; kind: string }[]
        // 我们的工具放行；AI 自己改文件、跑命令：关着一律拒绝，全能模式放行（ask 模式先按这一问的 beforeTool 判）
        const ours = !ACTING.has(call.kind ?? '') && OURS.test(`${call.title ?? ''}`)
        const gate = mode === 'ask' ? s.gates.get(String(params.sessionId)) : undefined
        const allow = ours || (mode !== 'locked' && (!gate || (await passGate([gateOf(call, call.toolCallId ? s.calls.get(call.toolCallId) : undefined, gate.root)], gate.ask, call.toolCallId))))
        const pick = options.find((x) => x.kind === (allow ? 'allow_once' : 'reject_once')) ?? options.find((x) => x.kind.startsWith(allow ? 'allow' : 'reject'))
        return pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } }
      })
      await p.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: APP.name, version: APP.version },
      })
      s.proc = p
      void p.exited.then(() => {
        if (s.ready === ready) s.ready = null
      })
      return p
    })().catch((e) => {
      if (s.ready === ready) s.ready = null
      throw e
    })
    s.ready = ready
    return ready
  }

  return {
    id: o.id,
    label,
    dispose: () => {
      for (const s of slots.values()) closeSlot(s)
    },
    async run(r) {
      if (o.loggedIn && !o.loggedIn()) throw new Error(o.loginHint)
      const mode = acpMode(r)
      const s = slotOf(mode)
      s.busy++
      try {
        const p = await ensure(r.cwd, mode)
        // 旁支：ACP 没有分叉，开新会话（history 是那一轮的问答，放在第一问前面）
        let sessionId = r.session && s.live.has(r.session) && !r.fork ? r.session : undefined
        const fresh = !sessionId
        if (!sessionId) {
          const mcpServers = r.mcp ? [{ type: 'http', name: MCP_NAME, url: r.mcp.url, headers: [{ name: 'Authorization', value: `Bearer ${r.mcp.token}` }] }] : []
          try {
            const res = await p.request<{ sessionId: string; configOptions?: unknown; models?: unknown }>('session/new', { cwd: r.cwd, mcpServers }, 120_000)
            sessionId = res.sessionId
            s.modelStates.set(sessionId, acpModelState(res))
          } catch (e) {
            const msg = String((e as Error).message)
            // 模型的服务商拒了 Key（「Authentication Fails」）不是命令行没登录：照原话报，界面认成模型鉴权失败
            throw new Error(/auth|key|login|credential|登录/i.test(msg) && !/authentication fails?\b|invalid (api )?key|incorrect api key/i.test(msg) ? `${o.loginHint}（${msg}）` : msg)
          }
          s.live.add(sessionId)
        }
        const sid = sessionId
        // 这一问选的模型、effort（task-m55m7）：和会话现在的不一样就先换
        await applyModel(p, s.modelStates.get(sid), sid, r).catch((e) => {
          throw tagSession(e as Error, sid)
        })
        let text = ''
        s.sinks.set(sid, (d) => {
          text += d
          r.onText(d)
        })
        if (mode === 'ask') s.gates.set(sid, { ask: r.beforeTool!, root: r.cwd })
        // 步骤：tool_call 是开始（我们 MCP 的、想的那几步不报），tool_call_update 报做完、出错；
        // 开始时没写全的（OpenCode 先报一个「bash」，跟着的 update 里才有那行命令）后面写全了再报一次「在做」
        const steps = new Map<string, { step: Omit<EngineStep, 'status'>; u: Record<string, unknown> }>()
        const onStep = r.onStep
        if (onStep)
          s.stepSinks.set(sid, (u) => {
            const id = String(u.toolCallId ?? '')
            const status = String(u.status ?? '')
            const had = steps.get(id)
            if (u.sessionUpdate === 'tool_call' || had) {
              const merged = had ? { ...had.u, ...u, rawInput: { ...(had.u.rawInput as object | undefined), ...(u.rawInput as object | undefined) } } : u
              const step = had && (status === 'completed' || status === 'failed') ? had.step : acpStep(merged as Parameters<typeof acpStep>[0])
              if (step && !had) {
                steps.set(id, { step, u: merged })
                onStep({ ...step, status: 'run' })
              } else if (had) {
                const next = step ?? had.step
                if (JSON.stringify(next) !== JSON.stringify(had.step)) onStep({ ...next, status: 'run' })
                steps.set(id, { step: next, u: merged })
              }
            }
            const st = steps.get(id)
            if (!st || (status !== 'completed' && status !== 'failed')) return
            steps.delete(id)
            const said = Array.isArray(u.content) ? (u.content as { content?: { text?: unknown } }[]).map((c) => (typeof c.content?.text === 'string' ? c.content.text : '')).join('\n') : ''
            onStep({ ...st.step, status: status === 'failed' ? 'err' : 'ok', ...(status === 'failed' ? { detail: firstLine(said) || t('失败') } : {}) })
          })
        const stop = () => p.notify('session/cancel', { sessionId: sid })
        r.signal.addEventListener('abort', stop)
        // 立即发送（task-irkps，只有 OpenCode）：答着时对同一个会话再发一次 session/prompt，它在这一步做完、下一步之前读到
        // （ACP 不回显，下一步开始时算读到）；最后一步时发的，第一问先返回、第二问接着跑，两个都返回才收尾。
        // Gemini 绝不能这样发：它中途再收一句会把正在做的这一轮取消（canInterject 为 false，这里也不订收件箱）
        const extra: Promise<unknown>[] = []
        let finished = false
        const unseen: string[] = []
        const pump = () => {
          if (finished || r.signal.aborted || !r.inbox) return
          for (const it of r.inbox.take()) {
            unseen.push(it.id)
            extra.push(p.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: it.text }, ...(it.images ?? []).map((i) => ({ type: 'image', mimeType: i.mime, data: i.data }))] }, 0).catch(() => undefined))
          }
        }
        const steer = o.id === 'opencode' && r.inbox ? r.inbox : null
        const offInbox = steer?.on(pump)
        // 插话以后开始的下一步：它读到了
        const sink = s.stepSinks.get(sid)
        if (steer)
          s.stepSinks.set(sid, (u) => {
            if (u.sessionUpdate === 'tool_call') for (const id of unseen.splice(0)) steer.seen(id)
            sink?.(u)
          })
        try {
          // ACP 没有单独的系统提示，开新会话时放在第一段话前面
          const prompt = fresh ? `${r.system}\n\n---\n\n${withHistory(r, true)}` : r.prompt
          const images = (r.images ?? []).map((i) => ({ type: 'image', mimeType: i.mime, data: i.data }))
          const first = p.request<{ stopReason?: string }>('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: prompt }, ...images] }, 0)
          if (steer) pump()
          const res = await first
          if (res.stopReason === 'refusal') throw new Error(t('{name} 拒绝回答', { name: label }))
          // 插话的那几问都返回了再收尾（等的时候又来的接着等）
          for (let n = 0; n < extra.length; ) {
            n = extra.length
            await Promise.all(extra)
          }
          finished = true
          for (const id of unseen.splice(0)) steer?.seen(id)
        } catch (e) {
          throw tagSession(e as Error, sid)
        } finally {
          finished = true
          offInbox?.()
          r.signal.removeEventListener('abort', stop)
          s.sinks.delete(sid)
          s.stepSinks.delete(sid)
          if (s.gates.get(sid)?.ask === r.beforeTool) s.gates.delete(sid)
        }
        if (r.signal.aborted) throw tagSession(aborted(), sid)
        return { text: text.trim(), session: sid }
      } finally {
        s.busy--
      }
    },
  }
}

/**
 * 全能模式关着时给 Gemini 的策略文件（gemini --policy，0.64.0 核过，写法见 geminicli.com 的 Policy engine）：跑命令、写文件、改文件、
 * 上网、子 Agent 一律拒绝，被拒的工具不进它的工具单（读、搜库里的文件照样能用，Gemini 的文件工具只认工作目录，也就是库）
 */
// 不翻：交给 Gemini 的规则（给 AI 的话）
export const GEMINI_POLICY = `[[rule]]
toolName = ["run_shell_command", "write_file", "replace", "web_fetch", "google_web_search", "invoke_agent"]
decision = "deny"
priority = 900
denyMessage = "全能模式关着：只能用 canvas 这组工具在库里动手。要更多请用户在 AI 输入框下面打开「全能模式」"
`

/**
 * gemini --acp 的参数（gemini --help，0.64.0 核过）：MCP 只接我们的。全能模式不问（omni）--approval-mode yolo（所有工具不问就用，同 --yolo）；
 * 全能每步来问（ask）default：跑命令、写文件、改文件、上网读网页都先发 session/request_permission，我们按 beforeTool 判；
 * 关着（locked）default 再加上面的策略文件（要批的来问我们、我们拒绝）
 */
export function geminiArgs(mode: AcpMode, policy: string): string[] {
  return ['--acp', '--approval-mode', mode === 'omni' ? 'yolo' : 'default', '--allowed-mcp-server-names', MCP_NAME, ...(mode === 'locked' ? ['--policy', policy] : [])]
}

/**
 * OpenCode 的权限（OPENCODE_CONFIG_CONTENT，opencode 1.19.3 的 `opencode debug agent build` 核过；规则是后写的赢）：
 * - 全能不问（omni）：「*」都放行（排在用户自己配的那些后面，盖过它们）；
 * - 全能每步来问（ask）：跑命令、改文件、读网页、碰库外的目录设 ask，来问我们、按 beforeTool 判；其余照 OpenCode 自己的默认（放行）。
 *   这里不能再加「*」: allow：用户自己配过的 webfetch、external_directory 在合并后的规则里排在前面，「*」排在它们后面会把这两样的 ask 盖掉
 *   （1.19.3 真跑核过：加了「*」读网页就不来问了）。用户自己设成 ask 的别的几样也会来问，按 beforeTool 判（不危险就放行）；
 * - 关着（locked）：改文件、跑命令、上网、碰库外、开子 Agent 都拒（用户自己配的 webfetch、external_directory 放行排在前面，后写的赢）
 */
export const OPENCODE_ASK = { bash: 'ask', edit: 'ask', webfetch: 'ask', external_directory: 'ask' } as const
export function opencodeConfig(mode: AcpMode): string {
  const permission = mode === 'omni' ? { '*': 'allow' } : mode === 'ask' ? OPENCODE_ASK : { edit: 'deny', bash: 'deny', webfetch: 'deny', websearch: 'deny', external_directory: 'deny', task: 'deny' }
  return JSON.stringify({ permission })
}

/** 关着时给 Gemini 的策略文件：起进程时写进一个新的临时文件夹，这个进程退出就删它那一份（换模式重起时新旧两份不互相删） */
function geminiPolicyFile(): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cn-gemini-')), 'policy.toml')
  writeFileSync(path, GEMINI_POLICY)
  return path
}

export const geminiEngine = () =>
  acpEngine({
    id: 'gemini',
    // 只接我们的 MCP；全能模式不问就用（给了 beforeTool 时每步来问）；关着 AI 想改文件、跑命令会来问，我们拒绝（策略文件先把它们拿掉）
    args: (_cwd, mode) => geminiArgs(mode, mode === 'locked' ? geminiPolicyFile() : ''),
    cleanup: (args) => {
      const policy = args[args.indexOf('--policy') + 1]
      if (args.includes('--policy') && policy) rmSync(dirname(policy), { recursive: true, force: true })
    },
    // 用到时才取（跟界面语言）
    get loginHint() {
      return t('Gemini 未登录：在终端运行 gemini，选「Log in with Google」，或设置 GEMINI_API_KEY')
    },
    // 没登录时 gemini --acp 要等一分钟才报错，先看有没有登录凭据
    loggedIn: () => geminiLoggedIn(),
  })

/** Gemini 有没有登录凭据（只看有没有，不读内容）：没登录时 gemini --acp 开会话要等一分钟才报错，拉模型、问之前先看这个 */
export function geminiLoggedIn(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_GENAI_USE_VERTEXAI || env.GOOGLE_CLOUD_PROJECT) return true
  const dir = join(env.HOME || homedir(), '.gemini')
  if (existsSync(join(dir, 'oauth_creds.json'))) return true
  try {
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as { security?: { auth?: { selectedType?: string } }; selectedAuthType?: string }
    return !!(settings.security?.auth?.selectedType || settings.selectedAuthType)
  } catch {
    return false
  }
}

export const opencodeEngine = () =>
  acpEngine({
    id: 'opencode',
    args: (cwd) => ['acp', '--cwd', cwd],
    // 全能模式都放行（给了 beforeTool 时跑命令、改文件那几样来问）；关着 OpenCode 自己改文件、跑命令、上网一律不许，改笔记走我们的工具
    env: (mode) => ({ OPENCODE_CONFIG_CONTENT: opencodeConfig(mode) }),
    get loginHint() {
      return t('OpenCode 未登录：在终端运行 opencode auth login')
    },
  })
