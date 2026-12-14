// Claude Code 一问的正文怎么拼（claude-text.ts，task-615my）。两份录像是 2.1.346 + Opus 5.5 真跑原样录下的 stream-json
// （去掉了签名、路径、会话号）：claude-cut 是本机转发口把回答在正文第 8 段后掐断、Claude Code 补一句再答一轮；
// claude-leak 是 ParaRead「解释」时模型先写了一小段档位标记、再想、然后什么正文都没写就结束。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeText, type ClaudeTextLine, HOLD } from '../src/claude-text'

const lines = (name: string): ClaudeTextLine[] =>
  readFileSync(join(__dirname, 'fixtures', name), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as ClaudeTextLine)
const ev = (event: object): ClaudeTextLine => ({ type: 'stream_event', event })
const start = (type: string) => ev({ type: 'content_block_start', content_block: { type } })
const text = (t: string) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })
const msg = ev({ type: 'message_start' })
const stop = ev({ type: 'message_stop' })
const cutLine: ClaudeTextLine = { type: 'user', isSynthetic: true }

function feed(ls: ClaudeTextLine[]) {
  const got: string[] = []
  const p = new ClaudeText((d) => got.push(d))
  for (const l of ls) p.line(l)
  return { p, streamed: got.join(''), final: p.final() }
}

describe('中途断了、Claude Code 补一轮（真录的）', () => {
  const r = feed(lines('claude-cut-2.1.346.jsonl'))

  it('补的那句「cut off mid-stream」不给出去', () => {
    expect(r.p.cuts).toBe(1)
    expect(r.streamed + r.final).not.toMatch(/cut off|Resume directly/)
  })

  it('边生成边给的：两轮照顺序接着，中间不加空行', () => {
    expect(r.streamed).toMatch(/^这里的 social contexts 指被试观看视频时的社交环境：一种是单人独自观看（individual setting），另一种是几这里的 social contexts 指观看视频时/)
  })

  it('接着写的那一轮从头又写了一遍：存下来的只有它，没有断在半截的那句', () => {
    expect(r.final.startsWith('这里的 social contexts 指观看视频时的社交环境')).toBe(true)
    expect(r.final).not.toContain('另一种是几这里')
    expect(r.final).not.toContain('individual setting')
  })
})

describe('中途断了：接着写的是从断的地方往下写', () => {
  it('两轮接起来就是完整的一段，存下来的也是', () => {
    const r = feed([msg, start('thinking'), start('text'), text('限定在情绪同质的视频内，'), text('相当于控制住刺激这个'), stop, cutLine, msg, start('text'), text('变量，剩下的差别更可能来自人格。'), stop])
    expect(r.final).toBe('限定在情绪同质的视频内，相当于控制住刺激这个变量，剩下的差别更可能来自人格。')
    expect(r.streamed).toBe(r.final)
  })
})

describe('漏出来的开头（真录的）', () => {
  it('先出的「ել<reasoning_effort>5</reasoning_effort>」后面跟着想的块：扔掉，一个字都不给；没有正文就是空的', () => {
    const r = feed(lines('claude-leak-2.1.346.jsonl'))
    expect(r.streamed).toBe('')
    expect(r.final).toBe('')
    expect(r.p.dropped).toBe(1)
  })

  it('扔掉开头那一小段以后后面的正文照常给', () => {
    const r = feed([msg, start('text'), text('ad<thinking_mode> </thinking_mode>'), start('thinking'), start('text'), text('**一句话**：'), text('social contexts 指两种观看情境。'), stop])
    expect(r.final).toBe('**一句话**：social contexts 指两种观看情境。')
    expect(r.streamed).toBe(r.final)
  })
})

describe('正常的回答不受影响', () => {
  it('先想再写：字一到就给', () => {
    const got: string[] = []
    const p = new ClaudeText((d) => got.push(d))
    for (const l of [msg, start('thinking'), start('text'), text('第一段')]) p.line(l)
    expect(got).toEqual(['第一段'])
  })

  it('没想直接写：先扣着，这一块完了、或者超过 HOLD 个字就给出去', () => {
    const got: string[] = []
    const p = new ClaudeText((d) => got.push(d))
    for (const l of [msg, start('text'), text('直接答')]) p.line(l)
    expect(got).toEqual([])
    p.line(text('x'.repeat(HOLD)))
    expect(got.join('')).toBe('直接答' + 'x'.repeat(HOLD))
    p.line(text('后面的'))
    expect(got.at(-1)).toBe('后面的')
    expect(p.final()).toBe('直接答' + 'x'.repeat(HOLD) + '后面的')
  })

  it('没想、短短一句就答完：答完时给出去', () => {
    const r = feed([msg, start('text'), text('好的。'), stop])
    expect(r.streamed).toBe('好的。')
    expect(r.final).toBe('好的。')
  })

  it('调完工具接着说的话另起一段（和以前一样），后面消息里的字不扣', () => {
    const r = feed([msg, start('thinking'), start('text'), text('我先看看。'), start('tool_use'), stop, msg, start('text'), text('看完了。'), stop])
    expect(r.final).toBe('我先看看。\n\n看完了。')
    expect(r.streamed).toBe(r.final)
  })
})
