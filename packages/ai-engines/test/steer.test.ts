// 立即发送（task-irkps）：Codex（答着时 turn/start 并进这一轮）、OpenCode（同一个会话再发 session/prompt）、Gemini（只能排队，绝不再发）。
// 假程序照真跑的顺序（fixtures/fake-codex.mjs、fake-acp.mjs 的 STEER 那段）；Claude Code 的在 claude-steer.test.ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { acpEngine, codexEngine, createInbox, type Engine, type EngineStep } from '../src'
import { canInterject } from '../src/shared'

const cwd = mkdtempSync(join(tmpdir(), 'cn-steer2-'))
const opened: Engine[] = []
afterAll(() => {
  for (const e of opened) e.dispose?.()
  rmSync(cwd, { recursive: true, force: true })
})
const fixture = (n: string) => join(__dirname, 'fixtures', n)
const mcp = { url: 'http://127.0.0.1:1/mcp', token: 'tok', tools: ['note_move'] }
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('等不到')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function go(e: Engine, prompt: string, env: Record<string, string>, signal = new AbortController().signal) {
  opened.push(e)
  Object.assign(process.env, env)
  const seen: string[] = []
  const inbox = createInbox((id) => seen.push(id))
  const steps: EngineStep[] = []
  let text = ''
  const p = e.run({ prompt, system: '系统', cwd, mcp, omni: true, inbox, signal, onStep: (s) => steps.push(s), onText: (d) => (text += d) })
  return { p, inbox, seen, steps, text: () => text }
}
const codex = () => codexEngine(process.execPath, [fixture('fake-codex.mjs')])
const opencode = () => acpEngine({ id: 'opencode', command: process.execPath, args: () => [fixture('fake-acp.mjs')], loginHint: 'x' })
const ENV = { FAKE_CODEX_STEER: '1', FAKE_ACP_STEER: '1', FAKE_STEP_MS: '150', FAKE_SUMMARY_MS: '0' }

describe('哪几家能立即发送', () => {
  it('canInterject：Claude Code、Codex、OpenCode、Key 那几家（走自带 OpenCode）能；Gemini、本机模型不能；不给工具的一问都不能', () => {
    for (const e of ['claude', 'codex', 'opencode', 'anthropic', 'deepseek'] as const) expect(canInterject(e, { tools: true })).toBe(true)
    for (const e of ['gemini', 'ollama', 'lmstudio'] as const) expect(canInterject(e, { tools: true })).toBe(false)
    expect(canInterject('claude', { tools: false })).toBe(false)
  })
})

describe('Codex', () => {
  it('f2 那一步时插「f3 别动」：并进这一轮（报 userMessage 就是读到了），f3 没做；没选模型用 model/list 的默认', async () => {
    const r = go(codex(), '改 f1..f5', ENV)
    await until(() => r.steps.some((s) => s.input.command === 'echo done >> f2.txt' && s.status === 'run'))
    r.inbox.push({ id: 'c1', text: '停，f3 别动' })
    const out = await r.p
    expect(r.seen).toEqual(['c1'])
    expect(r.steps.filter((s) => s.status === 'ok').map((s) => s.input.command)).toEqual(['echo done >> f1.txt', 'echo done >> f2.txt', 'echo done >> f4.txt', 'echo done >> f5.txt'])
    expect(out.text).toContain('跳过 3')
    expect(out.text).toContain('模型 gpt-6.1-terra')
    expect(r.inbox.close()).toEqual([])
  })
  it('最后一步时插的（这一轮刚结束）：turn/start 开了新的一轮，接着等它答完，字和步骤都在这一问里', async () => {
    const r = go(codex(), '改 f1..f2', { ...ENV, FAKE_SUMMARY_MS: '300' })
    await until(() => r.text().includes('做完了'))
    r.inbox.push({ id: 'c2', text: '再给 f1 加一行' })
    const out = await r.p
    expect(out.text).toContain('收到：再给 f1 加一行')
    expect(r.steps.filter((s) => s.status === 'ok').map((s) => s.input.command)).toContain('echo extra >> f1.txt')
    expect(r.seen).toEqual(['c2'])
  })
})

describe('OpenCode', () => {
  it('f2 那一步时插「f3 别动」：同一个会话再发 session/prompt，下一步开始时算读到，两问都返回才收尾', async () => {
    const r = go(opencode(), '改 f1..f5', ENV)
    await until(() => r.steps.some((s) => s.input.command === 'echo done >> f2.txt' && s.status === 'run'))
    r.inbox.push({ id: 'o1', text: '停，f3 别动' })
    const out = await r.p
    expect(r.seen).toEqual(['o1'])
    expect(r.steps.filter((s) => s.status === 'ok').map((s) => s.input.command)).toEqual(['echo done >> f1.txt', 'echo done >> f2.txt', 'echo done >> f4.txt', 'echo done >> f5.txt'])
    expect(out.text).toContain('跳过 3')
  })
  it('最后一步时插的：第一问先返回，第二问接着做完才收尾，不丢', async () => {
    const r = go(opencode(), '改 f1..f2', { ...ENV, FAKE_SUMMARY_MS: '300' })
    await until(() => r.text().includes('做完了'))
    r.inbox.push({ id: 'o2', text: '再给 f1 加一行' })
    const out = await r.p
    expect(out.text).toContain('收到：再给 f1 加一行')
    expect(r.seen).toEqual(['o2'])
  })
})

describe('Gemini 只能排队', () => {
  it('给了收件箱也不取（它中途再收一句会取消这一轮）：答完收件箱里的原样退回，宿主放进排队', async () => {
    const e = acpEngine({ id: 'gemini', command: process.execPath, args: () => [fixture('fake-acp.mjs')], loginHint: 'x' })
    const r = go(e, '改 f1..f3', ENV)
    await until(() => r.steps.some((s) => s.status === 'run'))
    r.inbox.push({ id: 'g1', text: 'f2 别动' })
    const out = await r.p
    expect(out.text).toContain('跳过 无')
    expect(r.seen).toEqual([])
    expect(r.inbox.close()).toEqual([{ id: 'g1', text: 'f2 别动' }])
  })
})

describe('OpenCode 模型鉴权失败（task-irkps 顺带）', () => {
  it('开会话时服务商拒了 Key（Authentication Fails）：照原话报，不加「OpenCode 未登录」；真没登录的照旧加', async () => {
    const mk = () => acpEngine({ id: 'opencode', command: process.execPath, args: () => [fixture('fake-acp.mjs')], loginHint: 'OpenCode 未登录' })
    const ask = (e: Engine) => (opened.push(e), e.run({ prompt: 'x', system: 's', cwd, mcp, signal: new AbortController().signal, onText: () => undefined }))
    process.env.FAKE_ACP_NEW_ERROR = 'Authentication Fails, Your api key: ****a1b2 is invalid'
    try {
      await expect(ask(mk())).rejects.toThrow(/^Authentication Fails/)
      process.env.FAKE_ACP_NEW_ERROR = 'Not authenticated: run opencode auth login'
      await expect(ask(mk())).rejects.toThrow(/^OpenCode 未登录（/)
    } finally {
      delete process.env.FAKE_ACP_NEW_ERROR
    }
  })
})
