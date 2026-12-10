/**
 * 测试集跑问 AI 的新路（2026-11-25 方案 B）：和软件同一份课堂工具（../../src/main/class/askTools.js）、同一份提示词（../../src/agent/prompt.ts）。
 * - loop：内置工具循环（@cn/ai-engines 的 runToolLoop），问模型用测试集给的引擎（DeepSeek：软件的 complete()）；
 * - claude：本机 Claude Code（@cn/ai-engines 的 claudeEngine），课堂工具经一个本机 MCP 服务交给它（画布笔记 agent 的 mcp-server.ts），全能模式关着。
 * 测试集的样本没连画布笔记的库：工具只有课堂那几样，和软件里没连库时一样；画布笔记 agent 的提交、点头这些不在这里（e2e ask-agent.mjs 管）。
 * Node 跑不了 TS：node scripts 前先打包（agent.vite.config.mjs → dist/agent-path.mjs，run.mjs 自动打）。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeEngine, loadShellPath, type LoopChat, runToolLoop } from '@cn/ai-engines'
import { startMcpServer, type McpServer } from '../../../notes/src/main/agent/mcp-server'
import { askToolSpecs, type AskCtx, classLead, runAskTool } from '../../src/main/class/askTools.js'
import { modeLine, systemFor } from '../../src/agent/prompt'

export interface AgentAskIn {
  engine: 'loop' | 'claude'
  /** loop 用：问模型 */
  chat?: LoopChat
  ctx: AskCtx
  question: string
  quote: { segId: string; at: number; text: string } | null
  model?: string
  effort?: string
  timeoutMs?: number
}

export interface AgentAskOut {
  text: string
  /** 调了哪些工具（名字和参数） */
  tools: { name: string; args: Record<string, unknown> }[]
}

let mcp: McpServer | null = null
/** 正在跑的那一问（一次只跑一问时 MCP 的工具调用记到它上面） */
let cur: { ctx: AskCtx; tools: AgentAskOut['tools'] } | null = null

async function server(): Promise<McpServer> {
  mcp ??= await startMcpServer(
    {
      tools: () => askToolSpecs({ mode: cur?.ctx.mode ?? 'class' }).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      call: async (name, args) => {
        if (!cur) return { text: '没有正在问的', isError: true }
        cur.tools.push({ name, args })
        return runAskTool(name, args, cur.ctx)
      },
    },
    { name: 'meetcaption-eval', version: '0' },
  )
  return mcp
}

/** 问一题：和软件里一样的系统提示、【模式】、【这节课】、用户说 */
export async function agentAsk(o: AgentAskIn): Promise<AgentAskOut> {
  const lead = classLead(o.ctx, { question: o.question, quote: o.quote, lang: 'zh' })
  const system = systemFor(o.ctx.mode)
  const label = o.engine === 'claude' ? 'claude' : 'meetcaption'
  const prompt = [modeLine(false, label, '', false), lead.text, '', `用户说：\n${o.question}`].join('\n')
  const tools: AgentAskOut['tools'] = []
  const signal = AbortSignal.timeout(o.timeoutMs ?? 300_000)
  if (o.engine === 'loop') {
    const specs = askToolSpecs({ mode: o.ctx.mode })
    const text = await runToolLoop({
      chat: o.chat!,
      system,
      prompt,
      tools: specs,
      call: async (name, args) => (tools.push({ name, args }), runAskTool(name, args, o.ctx)),
      ...(o.model ? { model: o.model } : {}),
      signal,
      onText: () => {},
    })
    return { text, tools }
  }
  await loadShellPath()
  const s = await server()
  cur = { ctx: o.ctx, tools }
  try {
    const out = await claudeEngine().run({
      prompt,
      system,
      cwd: mkdtempSync(join(tmpdir(), 'mc-eval-cwd-')),
      mcp: { url: s.url, token: s.token, tools: askToolSpecs({ mode: o.ctx.mode }).map((x) => x.name) },
      omni: false,
      ...(o.model ? { model: o.model } : {}),
      ...(o.effort ? { effort: o.effort } : {}),
      signal,
      onText: () => {},
    })
    return { text: out.text, tools }
  } finally {
    cur = null
  }
}

/** 跑完关掉本机 MCP 服务 */
export async function closeAgent() {
  await mcp?.close()
  mcp = null
}
