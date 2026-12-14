/**
 * AI 对话里派出去的子 Agent（task-wejy8）：一段对话一份清单，画布笔记右栏、读 PDF、ParaRead、iPad 经 Mac 那一路都用这一个样子。
 * 字段名是和 iPad（丙线）说好的共通字段，要改先问调度。不碰 Node、不碰 Electron。
 */
import { t } from './i18n'

/** run 在跑；ok 做完了；err 失败；cut 中断了（软件退出、进程没了、停掉了） */
export type SubAgentStatus = 'run' | 'ok' | 'err' | 'cut'

export interface SubAgent {
  id: string
  /** 派它时写的那句描述（「信号处理前置知识可视化页」） */
  name: string
  /** 毫秒 */
  startedAt: number
  endedAt?: number
  /** 现在在做的那一步，和对话里的步骤行同一个说法（「运行命令 ls -la」） */
  step?: string
  status: SubAgentStatus
  /** 做完时：它报回来的头一句、做好的文件（库里的是相对库根的路径，库外的是绝对路径） */
  result?: { label: string; paths?: string[] }
}

/** 宿主自己留着的（不发给 iPad）：重新运行时照原来的话再派一个 */
export interface SubAgentRecord extends SubAgent {
  prompt?: string
}

/** 只留共通字段（发给 iPad、发给界面） */
export const publicAgent = (a: SubAgentRecord): SubAgent => ({
  id: a.id,
  name: a.name,
  startedAt: a.startedAt,
  ...(a.endedAt !== undefined ? { endedAt: a.endedAt } : {}),
  ...(a.step ? { step: a.step } : {}),
  status: a.status,
  ...(a.result ? { result: a.result } : {}),
})

/** 软件重开：上次还在跑的都没了（进程跟着软件退出了），记成中断了 */
export const cutRunning = (list: SubAgentRecord[], at: number): SubAgentRecord[] => list.map((a) => (a.status === 'run' ? { ...a, status: 'cut', endedAt: a.endedAt ?? at } : a))

/** 跑了多久（「12 秒」「3 分 05 秒」「1 小时 02 分」） */
export function agentTook(a: Pick<SubAgent, 'startedAt' | 'endedAt'>, now: number): string {
  const s = Math.max(0, Math.round(((a.endedAt ?? now) - a.startedAt) / 1000))
  if (s < 60) return t('{s} 秒', { s })
  const m = Math.floor(s / 60)
  if (m < 60) return t('{m} 分 {s} 秒', { m, s: String(s % 60).padStart(2, '0') })
  return t('{h} 小时 {m} 分', { h: Math.floor(m / 60), m: String(m % 60).padStart(2, '0') })
}

/**
 * 重新运行时交给主 Agent 的那段话：照原来的描述和原话再派一个，放后台（不翻：写给 AI 的提示词）
 */
export const rerunPrompt = (a: Pick<SubAgentRecord, 'name' | 'prompt'>) =>
  // ui-text-keep：写给 AI 的提示词，不在界面上
  `上次派的子 Agent「${a.name}」没有做完（中断或失败了）。用 Agent 工具照原来的描述和要求重新派一个，放在后台跑（run_in_background: true），派完简短说一句就结束这一轮，做完了再报结果。${a.prompt ? `\n原来交给它的话：\n${a.prompt}` : ''}`

/**
 * 派子 Agent 默认放后台（task-wejy8）：这一问马上答完、用户能接着问，子 Agent 做完命令行自己再起一轮报结果。
 * 宿主写在每条消息开头（系统提示在一个会话里定死，旧会话也要听到），只给 Claude Code（Agent 工具的 run_in_background）
 */
// ui-text-keep：写给 AI 的提示词，不在界面上
export const BG_AGENT_RULE = '派子 Agent 时放在后台（Agent 工具 run_in_background: true），派完用一两句话说派了什么、做好放在哪，就结束这一轮，不要等它、不要用 sleep 或反复查看去等；它做完软件会自动叫你，那时用一两句话报结果（做好的文件写成链接）。'
