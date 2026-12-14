// 真问一次本机 Claude Code（画布笔记 AI 对话、读 PDF、ParaRead AI 问答那条路：留会话、只聊天），本机转发口
// （test/cut-proxy.mjs，ParaRead 的 cc-cut.mjs 也用它）把第一次回答在正文出来几段以后掐断，Claude Code 自己补一句「接着写」再答一轮（task-615my）。
// 看：补的那句不露出来、两轮的字都在、接着写的那一轮从头又写时只留它。花 2 次调用（Opus、low）。
// CN_REAL_AI=1 CN_REAL_CUT=1 npx vitest run packages/ai-engines/test/real-cut.test.ts；CN_REAL_CUT_CLAUDE=<记录原样输出的 claude 包一层> 换一个 claude
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { claudeEngine, loadShellPath } from '../src'
// @ts-expect-error 测试用的 .mjs，没有类型
import { cutProxy } from './cut-proxy.mjs'

it.skipIf(!process.env.CN_REAL_AI || !process.env.CN_REAL_CUT)('中途断了、Claude Code 补一轮：接好', async () => {
  await loadShellPath()
  const proxy = await cutProxy({ mark: 'social contexts', after: 8 })
  const old = process.env.ANTHROPIC_BASE_URL
  process.env.ANTHROPIC_BASE_URL = proxy.url
  const deltas: string[] = []
  try {
    const r = await claudeEngine(process.env.CN_REAL_CUT_CLAUDE).run({
      prompt: '论文 AMIGOS 的摘要里说 "we elicited affect using both short and long videos in two social contexts, one with individual viewers and one with groups of viewers"。用三四句话解释 social contexts 在这里指什么、为什么要分两种。',
      system: '你在给一位计算机工程硕士讲论文。用简体中文回答，不要客套话，不用破折号。',
      cwd: mkdtempSync(join(tmpdir(), 'cn-real-cut-')),
      model: 'opus',
      effort: 'low',
      keepSession: true,
      signal: AbortSignal.timeout(240_000),
      onText: (d) => deltas.push(d),
    })
    const streamed = deltas.join('')
    console.log(JSON.stringify({ log: proxy.log(), streamed, text: r.text }, null, 2))
    if (process.env.CN_REAL_CUT_OUT) writeFileSync(process.env.CN_REAL_CUT_OUT, JSON.stringify({ log: proxy.log(), deltas, text: r.text }, null, 2))
    expect(proxy.cuts()).toBe(1)
    expect(streamed + r.text).not.toMatch(/cut off|Resume directly|Output token limit/)
    expect(r.text.length).toBeGreaterThan(40)
  } finally {
    if (old === undefined) delete process.env.ANTHROPIC_BASE_URL
    else process.env.ANTHROPIC_BASE_URL = old
    await proxy.close()
  }
}, 300_000)
