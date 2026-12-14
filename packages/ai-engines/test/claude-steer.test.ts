// Claude Code 立即发送（task-irkps）：假的 claude 照 2.1.346 真跑的顺序吐（fixtures/fake-claude-steer.mjs）。
// 中途写进去的话下一步就读到、回显了报「读到了」；最后一步时写进去的，命令行另起一轮答，这一问等它答完才收尾（以前那一轮的字被丢掉）；
// 全能模式关着时也用 stream-json 起，这一问答完才关标准输入
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { claudeEngine, createInbox, type EngineStep } from '../src'

const cwd = mkdtempSync(join(tmpdir(), 'cn-steer-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))
const fixture = join(__dirname, 'fixtures', 'fake-claude-steer.mjs')

const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('等不到')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function run(o: { omni: boolean; prompt: string; env?: Record<string, string>; signal?: AbortSignal }) {
  const seen: string[] = []
  const inbox = createInbox((id) => seen.push(id))
  const steps: EngineStep[] = []
  let text = ''
  const saved = { ...process.env }
  Object.assign(process.env, o.env ?? {})
  const argv = join(cwd, `argv-${Math.random()}.txt`)
  process.env.FAKE_CLAUDE_ARGV = argv
  const p = claudeEngine(process.execPath, [fixture]).run({
    prompt: o.prompt,
    system: 's',
    cwd,
    omni: o.omni,
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't', tools: ['note_move'] },
    inbox,
    signal: o.signal ?? new AbortController().signal,
    onStep: (s) => steps.push(s),
    onText: (d) => (text += d),
  })
  process.env = saved
  return { p, inbox, seen, steps, text: () => text, argv: () => JSON.parse(readFileSync(argv, 'utf8').trim().split('\n')[0]!) as string[] }
}

describe('Claude Code 立即发送', () => {
  for (const omni of [true, false]) {
    it(`${omni ? '全能模式（常驻）' : '全能模式关着（这一问答完关标准输入）'}：f2 那一步时写进「f3 别动」，下一步就读到、回显报读到了，f3 没做，同一个回答`, async () => {
      const r = run({ omni, prompt: '改 f1..f5' })
      await until(() => r.steps.some((s) => s.id === 'b2' && s.status === 'run'))
      expect(r.inbox.push({ id: 'm1', text: '停，f3 别动' })).toBe(true)
      const out = await r.p
      expect(r.seen).toEqual(['m1'])
      const done = r.steps.filter((s) => s.status === 'ok').map((s) => s.id)
      expect(done).toEqual(['b1', 'b2', 'b4', 'b5'])
      expect(out.text).toContain('收到：停，f3 别动')
      expect(out.text).toContain('跳过 3')
      expect(r.argv()).toContain('--replay-user-messages')
      expect(r.argv()).toContain('--input-format')
      // 答完了：收件箱关了还有剩的就是没交出去的（这里没有）
      expect(r.inbox.close()).toEqual([])
    })
  }

  it('最后一步时插的（总结写着时）：命令行另起一轮，这一问等它答完才收尾，两段字都在同一个回答里，没被当成子 Agent 报告丢掉', async () => {
    const r = run({ omni: true, prompt: '改 f1..f2', env: { FAKE_SUMMARY_MS: '400' } })
    await until(() => r.text().includes('做完了'))
    r.inbox.push({ id: 'm2', text: '另外，再给 f1 追加一行 extra' })
    const out = await r.p
    expect(out.text).toContain('做完了，跳过 无。')
    // 第二轮那一步（另起的）也报在这一问上
    expect(r.steps.filter((s) => s.status === 'ok').map((s) => s.id)).toHaveLength(3)
    expect(r.seen).toEqual(['m2'])
  })

  it('这一问已经收尾以后再来的话：不收（留在收件箱，宿主退回排队），不丢', async () => {
    const r = run({ omni: false, prompt: '改 f1..f1' })
    await r.p
    r.inbox.push({ id: 'late', text: '晚到的' })
    expect(r.inbox.close()).toEqual([{ id: 'late', text: '晚到的' }])
    expect(r.seen).toEqual([])
  })

  it('停下：还有没读到的插话时整个进程结束（不留给命令行另起一轮），这一问报停下了', async () => {
    const ac = new AbortController()
    const r = run({ omni: true, prompt: '改 f1..f5', env: { FAKE_STEP_MS: '600' }, signal: ac.signal })
    await until(() => r.steps.some((s) => s.id === 'b1' && s.status === 'run'))
    r.inbox.push({ id: 'm3', text: 'f4 别动' })
    ac.abort()
    await expect(r.p).rejects.toMatchObject({ name: 'AbortError' })
    expect(r.seen).toEqual([])
  })
})

describe('立即发送带图（task-irkps 第二轮）', () => {
  it('Claude Code：带图的那句写成字 + 图块的一行，照样读到；canInterjectImages 只认 Claude Code', async () => {
    const { canInterjectImages } = await import('../src/shared')
    expect(canInterjectImages('claude', { tools: true })).toBe(true)
    for (const e of ['codex', 'opencode', 'gemini', 'anthropic'] as const) expect(canInterjectImages(e, { tools: true })).toBe(false)
    const r = run({ omni: true, prompt: '改 f1..f3' })
    await until(() => r.steps.some((s) => s.id === 'b1' && s.status === 'run'))
    r.inbox.push({ id: 'img', text: '看这张图，f2 别动', images: [{ mime: 'image/png', data: 'iVBORw0KGgo=', path: '/tmp/x.png' }] })
    const out = await r.p
    expect(r.seen).toEqual(['img'])
    // 假 claude 把图块记成字里的样子：文字照样读到了
    expect(out.text).toContain('收到：看这张图，f2 别动')
    expect(r.steps.filter((s) => s.status === 'ok').map((s) => s.id)).toEqual(['b1', 'b3'])
  })
})
