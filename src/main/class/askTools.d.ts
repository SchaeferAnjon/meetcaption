// askTools.js 的类型（src/agent/index.ts 是 TypeScript，引这个 JS 模块时用）
export const RECORD_TAIL: string

export interface AskSeg {
  id: string
  startedAt: number
  text: string
  who?: string
  speaker?: string
  sentences?: { text?: string; tr?: string }[]
}

export interface AskCtx {
  session: { id?: string; startedAt: number; endedAt?: number | null; title?: string; mode?: string }
  segments: AskSeg[]
  live: boolean
  now: number
  mode: string
  dir: string
  pages: { mat: number; matId: string; matName: string; n: number; text: string }[]
  notes: unknown
  project: { context?: string } | null
  linked: boolean
  search?: (query: string, signal?: AbortSignal) => Promise<{ title: string; url: string; date?: string; summary?: string }[]>
  todo?: (text: string, due: string | null) => Promise<string>
}

export interface AskSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  label(args: Record<string, unknown>): string
}

export function clockOf(ctx: AskCtx): (ms: number) => string
export function parseWhen(s: unknown, ctx: AskCtx): number | null
export function askToolSpecs(o?: { mode?: string; linked?: boolean; search?: boolean }): AskSpec[]
export function runAskTool(name: string, args: Record<string, unknown>, ctx: AskCtx, o?: { signal?: AbortSignal; write?: (fn: (md: string | null) => string) => Promise<void> }): Promise<{ text: string; isError?: boolean }>
export function appendTail(md: string | null, block: string): string
export function classRules(mode?: string): string
export function classLead(
  ctx: AskCtx,
  o: { question: string; quote?: { segId: string; at: number; text: string; sel?: string } | null; lang?: string; slides?: { list: string; attach: unknown[] } | null },
): { text: string; range: { from: number; to: number } | null; shown: number; total: number; scope: string }
